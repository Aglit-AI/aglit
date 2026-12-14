#!/usr/bin/env node

/**
 * iOS deployment script
 * Builds and submits iOS app using Xcode
 */

const { execSync, execFileSync, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { updateAppReviewNotes } = require('./app-review-notes');
const { resolveReleaseOutput, reserveReleaseOutput } = require('./release-output.cjs');
const { scanZip: scanReleaseZip } = require('./security-scan-release');
const { startStage } = require('../../../scripts/deploy/build-stage.cjs');
function prepareStoreTargetsReceipt(destination, version, build) {
  const files=require('../../../scripts/deploy/package-receipt-files.cjs');
  files.directory(destination);
  const file=path.join(destination,'store-targets.json'),previous=files.read(file);
  if(previous){
    let saved;try{saved=JSON.parse(previous.bytes);}catch{throw Error('Existing iOS store target receipt is invalid; preserve it');}
    if(!saved||Object.keys(saved).sort().join(',')!=='build,checkedAt,targets,version'||saved.version!==version||saved.build!==build||
      !Number.isSafeInteger(saved.checkedAt)||saved.checkedAt<=0||saved.checkedAt>Date.now()||!Array.isArray(saved.targets)||saved.targets.length!==2||
      saved.targets.some((target,index)=>target?.target!==['testflight','app-store'][index]||!['submitted','failed'].includes(target.state)))throw Error('Existing iOS store target receipt differs; preserve it');
  }
  return record=>{
    files.unchanged(file,previous);
    // Keep the original outcome, including a failed submission. A repeat is a
    // separate observation of the same exact uploaded version and build.
    files.exclusive(previous?path.join(destination,'store-targets-'+crypto.randomUUID()+'.json'):file,JSON.stringify(record)+'\n');
    if(previous)files.unchanged(file,previous);
  };
}
function timeNativeCommand(command) {
  if (!command.includes('xcodebuild') || !/(?:\barchive\b|\bbuild\b|-exportArchive)/.test(command)) return () => {};
  return startStage('mobile-ios', /-exportArchive/.test(command) ? 'export-sign' : 'compile');
}

async function authorizePipelineRelease() {
  if (process.env.AGLIT_IOS_CLI_CLOUD_SCOPE) return require('../../../scripts/deploy/ios-cli-cloud-scope.cjs').authorizeCliIos();
  if (process.env.AGLIT_IOS_RETAINED_RELEASE_RECEIPT) return require('../../../scripts/deploy/retained-ios-release.cjs').authorizeRetainedIosRelease();
  if (!process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID && !process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION) return;
  if (!process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION) {
    throw new Error('Pipeline release authorization is required before store changes');
  }
  return require('../../../scripts/deploy/pipeline-release-authorize.cjs').authorizePipelineRelease();
}

const explicitCodeSignKeychain = (process.env.AGLIT_IOS_CODE_SIGN_KEYCHAIN || '').trim();

const EXPO_PUBLIC_ENV_MAPPINGS = Object.freeze({
  GOOGLE_LOGIN_WEB_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_LOGIN_WEB_CLIENT_ID',
  GOOGLE_LOGIN_IOS_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_LOGIN_IOS_CLIENT_ID',
  GOOGLE_LOGIN_ANDROID_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_LOGIN_ANDROID_CLIENT_ID',
});

function assignLoadedEnvValue(key, value, { override = false, env = process.env } = {}) {
  if (override || !env[key]) {
    env[key] = value;
  }

  const expoPublicKey = EXPO_PUBLIC_ENV_MAPPINGS[key];
  if (expoPublicKey && (override || !env[expoPublicKey])) {
    env[expoPublicKey] = env[key];
  }
}

const {operatorConfigurationRoots,readOperatorFile}=require('../../../scripts/deploy/pipeline-operator-config.cjs');
let operatorRoots;
// Load environment variables from env files
function loadEnvFile(envPath, options = {}) {
  const { override = false } = options;
  if (fs.existsSync(envPath)) {
    const envContent = readOperatorFile(envPath,{bound:operatorRoots.bound}).toString('utf8');
    envContent.split('\n').forEach(line => {
      const match = line.match(/^([^=:#]+)=(.*)$/);
      if (match) {
        const key = match[1].trim();
        const value = match[2].trim();
        assignLoadedEnvValue(key, value, { override });
      }
    });
  }
}

// Load env from repo root (shared first, then development, then local override)
const repoRoot = path.join(__dirname, '..', '..', '..');
const LOW_RESOURCE_RUN_PATH = path.join(repoRoot, 'scripts', 'dev', 'low-resource-run.js');
const rawArgs = process.argv.slice(2);
// Only explicit saved-artifact recovery reads the original frozen source/auth in place.
const recoveryReceipt = rawArgs.includes('--submit-only') && rawArgs.includes('--testflight-internal-only') ? getArgValue(rawArgs, '--package-build-receipt') : null;
const recoverySource = recoveryReceipt ? require('./ios-package-upload.cjs').packageSource(recoveryReceipt).sourceRoot : null;
const envRoot = recoverySource || repoRoot;
const sourcePackageRoot = path.join(envRoot, 'packages/mobile-app');
operatorRoots=operatorConfigurationRoots({sourceRoot:envRoot,packagePath:'packages/mobile-app'});
loadEnvFile(path.join(operatorRoots.operatorRoot, '.env.shared'));
const envPreset =
  (process.env.AGLIT_ENV_PRESET || process.env.ENV_PRESET || '').trim().toLowerCase() ||
  (rawArgs.includes('--prod') || rawArgs.includes('--production') ? 'production' : '') ||
  (rawArgs.includes('--dev') || rawArgs.includes('--development') ? 'development' : '') ||
  // Deploy scripts should default to production creds.
  (process.env.NODE_ENV === 'development' ? 'development' : 'production');
const rootEnvFile = envPreset === 'development' ? '.env.development' : '.env.production';
loadEnvFile(path.join(operatorRoots.operatorRoot, rootEnvFile));
loadEnvFile(path.join(operatorRoots.operatorRoot, '.env.local'), { override: true });
loadEnvFile(path.join(operatorRoots.operatorPackageRoot, '.env.local'), { override: true });
// A release-specific signing selection must survive local env loading and the lease child.
if (explicitCodeSignKeychain) {
  process.env.AGLIT_IOS_CODE_SIGN_KEYCHAIN = explicitCodeSignKeychain;
}

// Configuration
const PACKAGE_JSON_PATH = path.join(__dirname, '..', 'package.json');
const APP_JSON_PATH = path.join(__dirname, '..', 'app.json');
const IOS_PROJECT_PATH = path.join(sourcePackageRoot, 'ios');
const INFO_PLIST_PATH = path.join(__dirname, '..', 'ios', 'AglitAI', 'Info.plist');
const PBXPROJ_PATH = path.join(__dirname, '..', 'ios', 'AglitAI.xcodeproj', 'project.pbxproj');
const IOS_ICON_SOURCE_PATH = path.join(__dirname, '..', 'assets', 'icon-ios.png');
const IOS_APP_ICON_PATH = path.join(
  __dirname,
  '..',
  'ios',
  'AglitAI',
  'Images.xcassets',
  'AppIcon.appiconset',
  'App-Icon-1024x1024@1x.png'
);
const WORKSPACE = 'AglitAI.xcworkspace';
const SCHEME = 'AglitAI';
const ASC_BASE_URL = 'https://api.appstoreconnect.apple.com/v1';
const EDITABLE_APP_STORE_VERSION_STATES = new Set([
  'PREPARE_FOR_SUBMISSION',
  'DEVELOPER_REJECTED',
  'REJECTED',
  'METADATA_REJECTED',
  'INVALID_BINARY',
]);
const APPROVED_OR_LIVE_APP_STORE_VERSION_STATES = new Set([
  'PENDING_APPLE_RELEASE',
  'PENDING_DEVELOPER_RELEASE',
  'PROCESSING_FOR_DISTRIBUTION',
  'READY_FOR_DISTRIBUTION',
  'READY_FOR_SALE',
  'PREORDER_READY_FOR_SALE',
]);
const PENDING_REVIEW_SUBMISSION_STATES = [
  'READY_FOR_REVIEW',
  'WAITING_FOR_REVIEW',
  'IN_REVIEW',
  'UNRESOLVED_ISSUES',
];
const HEAVY_DEPLOY_LEASE_SCRIPT = path.join(
  repoRoot,
  'scripts',
  'deploy',
  'with-heavy-deploy-lease.js'
);

function buildHeavyDeployLeaseInvocation(
  args,
  { env = process.env, leaseScriptExists = fs.existsSync } = {}
) {
  const inheritedOwnerPid = Number(env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID);
  if (Number.isInteger(inheritedOwnerPid) && inheritedOwnerPid > 0) {
    return null;
  }
  if (!leaseScriptExists(HEAVY_DEPLOY_LEASE_SCRIPT)) {
    throw new Error(`Heavy deploy lease helper not found: ${HEAVY_DEPLOY_LEASE_SCRIPT}`);
  }
  return {
    command: process.execPath,
    args: [
      HEAVY_DEPLOY_LEASE_SCRIPT,
      '--label',
      'ios-review',
      '--',
      process.execPath,
      __filename,
      ...args,
    ],
  };
}

function rerunUnderHeavyDeployLease(args) {
  const invocation = buildHeavyDeployLeaseInvocation(args);
  if (!invocation) {
    return false;
  }
  log('Direct iOS deploy invocation detected; acquiring the shared heavy-deploy lease.');
  const result = spawnSync(invocation.command, invocation.args, {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'inherit',
  });
  if (result.error) {
    throw result.error;
  }
  process.exitCode = Number.isInteger(result.status) ? result.status : 1;
  return true;
}

function shouldCleanIosBuild(args) {
  if (args.includes('--clean') && args.includes('--skip-clean')) throw new Error('Select either --clean or --skip-clean');
  return args.includes('--clean');
}

function requestHeavyDeployLeaseRelease(
  reason = 'iOS build and upload completed; external review polling remains',
  env = process.env
) {
  const signalPath = String(env.AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH || '').trim();
  if (!signalPath) {
    return false;
  }
  const temporary = `${signalPath}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(signalPath), { recursive: true });
  fs.writeFileSync(temporary, `${reason}\n`);
  fs.renameSync(temporary, signalPath);
  log('Released the shared heavy-deploy slot before external App Store processing waits.');
  return true;
}

function resolveSubmitForReview(args, env = process.env) {
  if (args.includes('--no-submit-for-review')) {
    return false;
  }
  if (args.includes('--submit-for-review')) {
    return true;
  }

  const configured = String(env.IOS_SUBMIT_FOR_REVIEW || '')
    .trim()
    .toLowerCase();
  return configured !== '0' && configured !== 'false';
}

const HANDSHAKE_TYPE = 'handshake';
const DEFAULT_IPC_TIMEOUT_MS = 60000;

function resolveUserDataPath() {
  const override = process.env.AGLIT_USER_DATA_PATH;
  if (override) {
    if (override.startsWith('~/')) return path.join(os.homedir(), override.slice(2));
    if (override.startsWith('~')) return path.join(os.homedir(), override.slice(1));
    return override;
  }
  return path.join(os.homedir(), '.aglit-ai');
}

function resolveIpcConfigPath() {
  const override = process.env.AGLIT_SDK_IPC_CONFIG_PATH;
  if (override && override.trim()) {
    return path.resolve(override.trim());
  }
  const ipcDir =
    (process.env.AGLIT_SDK_IPC_DIR && process.env.AGLIT_SDK_IPC_DIR.trim()) ||
    path.join(resolveUserDataPath(), 'ipc');
  return path.join(ipcDir, 'sdk-ipc.json');
}

function loadIpcConfig() {
  const configPath = resolveIpcConfigPath();
  if (!fs.existsSync(configPath)) {
    throw new Error(`Local SDK IPC config not found at ${configPath}. Is the desktop app running?`);
  }
  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed?.endpoint || !parsed?.token) {
    throw new Error('Local SDK IPC config is missing endpoint or token.');
  }
  return parsed;
}

function callIpc(request, timeoutMs = DEFAULT_IPC_TIMEOUT_MS) {
  const config = loadIpcConfig();
  const requestId =
    typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : crypto.randomBytes(16).toString('hex');
  const payload = { id: requestId, request };

  return new Promise((resolve, reject) => {
    const socket = net.createConnection(config.endpoint);
    let buffer = '';
    let settled = false;

    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) {
        reject(error);
      } else {
        resolve(result);
      }
    };

    const timer = setTimeout(() => {
      finish(new Error(`Local SDK IPC timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    const handleMessage = message => {
      if (message.type === HANDSHAKE_TYPE) {
        if (message.ok !== true) {
          finish(new Error('Local SDK IPC handshake rejected'));
        }
        return;
      }

      if (message.id !== requestId) {
        return;
      }

      if (message.ok === false) {
        finish(new Error(message.error || 'Local SDK IPC error'));
        return;
      }

      finish(undefined, message.result);
    };

    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) {
          continue;
        }
        try {
          handleMessage(JSON.parse(line));
        } catch (error) {
          finish(error);
        }
      }
    });

    socket.on('error', error => {
      clearTimeout(timer);
      finish(error);
    });

    socket.on('connect', () => {
      clearTimeout(timer);
      socket.write(`${JSON.stringify({ type: HANDSHAKE_TYPE, token: config.token })}\n`);
      socket.write(`${JSON.stringify(payload)}\n`);
    });

    socket.on('close', () => {
      clearTimeout(timer);
    });
  });
}

function executeToolIpc(employeeId, requestBody, timeoutMs) {
  return callIpc(
    {
      method: 'POST',
      path: `/agents/${encodeURIComponent(employeeId)}/tools/execute`,
      body: requestBody,
    },
    timeoutMs
  );
}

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
  const finish = timeNativeCommand(command);
  try {
    const result = execSync(command, {
      stdio: options.silent ? 'pipe' : 'inherit',
      cwd: options.cwd || process.cwd(),
      encoding: 'utf8',
      env: { ...process.env, ...options.env },
    });
    finish('succeeded');
    return result;
  } catch (err) {
    finish('failed');
    if (!options.allowFail) {
      // Sanitize password from error logs too
      const sanitizedCommand = options.sanitize
        ? command.replace(/--password\s+"[^"]+"/g, '--password "***"')
        : command;
      error(`Command failed: ${sanitizedCommand}`);
      error(err.message);
      throw new Error(`Command failed: ${sanitizedCommand}`);
    }
    return null;
  }
}

async function runUploadCommand(command, options = {}) {
  if (!options.silent) {
    const sanitizedCommand = options.sanitize
      ? command.replace(/--password\s+"[^"]+"/g, '--password "***"')
      : command;
    log(`Running: ${sanitizedCommand}`);
  }

  const scratch = await require('../../../scripts/deploy/ios-upload-scratch.cjs').prepareUploadScratch({ sourceRoot: envRoot });
  const result = spawnSync('bash', ['-lc', command], {
    cwd: options.cwd || process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, ...options.env, ...scratch.env },
  });
  const stdout = result.stdout || '';
  const stderr = result.stderr || '';
  const output = `${stdout}\n${stderr}`;
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);

  const uploadReportedError =
    /\bERROR:\s+\[altool\./.test(output) ||
    /A required agreement is missing or has expired/.test(output);
  const semanticSuccess = !result.error && !result.signal && result.status === 0 && !uploadReportedError;
  try {
    const cleanup = await scratch.complete(result, semanticSuccess);
    if (cleanup.disposition !== 'removed') log(`Upload scratch cleanup ${cleanup.disposition}: ${cleanup.reason}; original evidence: ${cleanup.evidence}`);
  } catch {
    // The remote upload outcome remains authoritative when local cleanup defers.
    log('Upload scratch cleanup deferred; preserve its original evidence.');
  }
  if (!semanticSuccess) {
    if (!options.allowFail) {
      const sanitizedCommand = options.sanitize
        ? command.replace(/--password\s+"[^"]+"/g, '--password "***"')
        : command;
      if (uploadReportedError) {
        error('App Store Connect upload reported an altool error.');
      }
      error(`Command failed: ${sanitizedCommand}`);
      if (result.error) {
        error(result.error.message);
      }
      process.exit(1);
    }
    return null;
  }

  return output;
}

function quoteShellArg(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

function resolveBoundedPositiveInt(value, fallback, min, max) {
  const parsed = Number.parseInt(String(value || '').trim(), 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, parsed));
}

function resolveXcodeJobCount() {
  const fallback = 1;
  return resolveBoundedPositiveInt(
    process.env.AGLIT_XCODE_JOBS || process.env.XCODE_JOBS,
    fallback,
    1,
    4
  );
}

function xcodebuildCommand(args) {
  return `xcodebuild -jobs ${resolveXcodeJobCount()} ${args}`;
}

function withLowResourceXcode(command) {
  if (process.env.AGLIT_DISABLE_LOW_RESOURCE_RUN === '1') {
    return command;
  }

  if (!fs.existsSync(LOW_RESOURCE_RUN_PATH)) {
    return command;
  }

  const jobCount = String(resolveXcodeJobCount());
  const env = {
    AGLIT_LOW_RESOURCE_THROTTLE: process.env.AGLIT_LOW_RESOURCE_THROTTLE || '1',
    AGLIT_LOW_RESOURCE_ALWAYS_YIELD: process.env.AGLIT_LOW_RESOURCE_ALWAYS_YIELD || '1',
    AGLIT_LOW_RESOURCE_NICE: process.env.AGLIT_LOW_RESOURCE_NICE || '20',
    AGLIT_LOW_RESOURCE_LOAD_RATIO: process.env.AGLIT_LOW_RESOURCE_LOAD_RATIO || '0.45',
    AGLIT_LOW_RESOURCE_EXTREME_LOAD_RATIO:
      process.env.AGLIT_LOW_RESOURCE_EXTREME_LOAD_RATIO || '0.85',
    AGLIT_LOW_RESOURCE_HIGH_RUN_MS: process.env.AGLIT_LOW_RESOURCE_HIGH_RUN_MS || '350',
    AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS: process.env.AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS || '1200',
    AGLIT_LOW_RESOURCE_EXTREME_RUN_MS: process.env.AGLIT_LOW_RESOURCE_EXTREME_RUN_MS || '200',
    AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS: process.env.AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS || '2200',
    IDEBuildOperationMaxNumberOfConcurrentCompileTasks:
      process.env.IDEBuildOperationMaxNumberOfConcurrentCompileTasks || jobCount,
    SWIFT_MAXIMUM_COMPILE_JOBS: process.env.SWIFT_MAXIMUM_COMPILE_JOBS || jobCount,
    COMPILER_INDEX_STORE_ENABLE: process.env.COMPILER_INDEX_STORE_ENABLE || 'NO',
    CLANG_INDEX_STORE_ENABLE: process.env.CLANG_INDEX_STORE_ENABLE || 'NO',
  };

  const envPrefix = Object.entries(env)
    .map(([key, value]) => `${key}=${quoteShellArg(value)}`)
    .join(' ');
  return `${envPrefix} ${quoteShellArg(process.execPath)} ${quoteShellArg(
    LOW_RESOURCE_RUN_PATH
  )} -- bash -lc ${quoteShellArg(command)}`;
}

function resolveDefaultKeychainPath() {
  const keychainOverride = (process.env.AGLIT_IOS_CODE_SIGN_KEYCHAIN || '').trim();
  const managedKeychain = require('../../../scripts/deploy/ios-signing-keychain.cjs').existingKeychain();
  if (!keychainOverride && managedKeychain) return managedKeychain;
  const repoSigningKeychain = path.join(
    os.homedir(),
    'Library',
    'Keychains',
    'aglit-signing.keychain-db'
  );
  const candidateKeychains = [keychainOverride].filter(Boolean);

  const defaultKeychain = run('security default-keychain -d user', {
    silent: true,
    allowFail: true,
  });
  if (typeof defaultKeychain === 'string') {
    const normalizedDefaultKeychain = defaultKeychain.trim().replace(/^"|"$/g, '');
    if (normalizedDefaultKeychain) {
      candidateKeychains.push(normalizedDefaultKeychain);
    }
  }
  candidateKeychains.push(repoSigningKeychain);

  return candidateKeychains.find(candidate => fs.existsSync(candidate)) || null;
}

function resolveCodeSignKeychainPaths() {
  const keychains = new Set();
  const primaryKeychain = resolveDefaultKeychainPath();
  if (primaryKeychain === require('../../../scripts/deploy/ios-signing-keychain.cjs').keychainPath) return [primaryKeychain];
  if (primaryKeychain) {
    keychains.add(primaryKeychain);
  }
  const repoSigningKeychain = path.join(
    os.homedir(),
    'Library',
    'Keychains',
    'aglit-signing.keychain-db'
  );
  if (fs.existsSync(repoSigningKeychain)) {
    keychains.add(repoSigningKeychain);
  }
  const loginKeychain = path.join(os.homedir(), 'Library', 'Keychains', 'login.keychain-db');
  if (fs.existsSync(loginKeychain)) {
    keychains.add(loginKeychain);
  }
  return Array.from(keychains);
}

function resolveCodeSignKeychainPassword(keychainPath) {
  const managedSigning = require('../../../scripts/deploy/ios-signing-keychain.cjs');
  if (keychainPath === managedSigning.keychainPath) return managedSigning.password();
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

function unlockCodeSignKeychain(keychainPath) {
  if (!keychainPath) {
    return;
  }
  const password = resolveCodeSignKeychainPassword(keychainPath);
  if (!password) {
    log('No signing keychain password configured; assuming keychain is already unlocked.');
    return;
  }

  const unlocked = spawnSync('python3', [
    path.join(repoRoot, 'scripts/deploy/managed-macos-unlock-keychains.py'),
  ], {
    input: JSON.stringify([{ path: keychainPath, password }]),
    encoding: 'utf8',
    timeout: 65000,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (unlocked.error || unlocked.status !== 0) {
    throw new Error('Could not unlock existing iOS signing keychain in its runtime GUI session.');
  }
  // The existing helper uses a private stdin/FIFO channel and removes its GUI
  // job afterward. Preserve key-item ACLs and never put credentials in argv.
  log(`Existing signing keychain unlocked in runtime GUI session: ${keychainPath}`);
}

function resolveXcodeCodeSignArgs() {
  const explicitFlags = (process.env.AGLIT_IOS_OTHER_CODE_SIGN_FLAGS || '').trim();
  if (explicitFlags) {
    return `OTHER_CODE_SIGN_FLAGS=${quoteShellArg(explicitFlags)}`;
  }

  const keychainPath = resolveDefaultKeychainPath();

  if (!keychainPath) return '';

  for (const candidateKeychain of resolveCodeSignKeychainPaths()) {
    unlockCodeSignKeychain(candidateKeychain);
  }
  log(`Using Xcode code signing keychain: ${keychainPath}`);
  return `OTHER_CODE_SIGN_FLAGS=${quoteShellArg(`--keychain ${keychainPath}`)}`;
}

function runWithLog(command, options = {}) {
  const logPath = options.logPath;
  if (!logPath) {
    throw new Error('runWithLog requires logPath');
  }
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.rmSync(logPath, { force: true });

  const teeCommand = `set -o pipefail; ${command} 2>&1 | tee ${quoteShellArg(logPath)}`;
  log(`Running: bash -lc ${quoteShellArg(teeCommand)}`);
  const finish = timeNativeCommand(command);
  const result = spawnSync('bash', ['-lc', teeCommand], {
    cwd: options.cwd || process.cwd(),
    env: { ...process.env, ...options.env },
    stdio: 'inherit',
    encoding: 'utf8',
  });
  finish(result.status === 0 ? 'succeeded' : 'failed');
  const output = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
  return {
    ok: result.status === 0,
    logPath,
    output,
    status: result.status,
    signal: result.signal,
  };
}

function summarizeLogTail(logText, maxLines = 80) {
  return logText
    .split('\n')
    .map(line => line.trimEnd())
    .filter(Boolean)
    .slice(-maxLines)
    .join('\n');
}

function reportXcodeFailure(result, label) {
  error(`${label} failed. Full Xcode log: ${result.logPath}`);
  const tail = summarizeLogTail(result.output);
  if (tail) {
    error(`Last Xcode log lines:\n${tail}`);
  }
}

function isRecoverableArchiveSigningFailure(logText, hasDistributionProfiles = false) {
  // Automatic archive signing may select stale development profiles. Complete
  // manual App Store profiles can sign at export instead; compilation failures
  // must never be hidden by this retry.
  const errors = logText.split('\n').filter(line => /\berror:/.test(line));
  if (hasDistributionProfiles && errors.length > 0 && errors.every(line =>
    /error: (?:No Accounts:|Provisioning profile ")/.test(line)
  )) return true;
  if (/errSecInternalComponent|Command CodeSign failed/i.test(logText)) return true;
  // Successful CodeSign commands also appear before unrelated bundle/compiler failures.
  const failedCommands =
    logText.match(/The following build commands failed:\s*\n([\s\S]*?)(?=\n(?:\(\d+ failures?\)|\*\*)|$)/i)?.[1] || '';
  return /^\s*CodeSign\s+.+(?:\.app|\.appex)(?:[\s/]|$)/m.test(failedCommands);
}

function listCodeSigningIdentityNames(keychainPath) {
  const target = keychainPath ? ` ${quoteShellArg(keychainPath)}` : '';
  const output = run(`security find-identity -v -p codesigning${target}`, {
    silent: true,
    allowFail: true,
  });
  if (typeof output !== 'string') {
    return [];
  }
  return output
    .split('\n')
    .map(line => {
      const match = line.match(/"([^"]+)"/);
      return match ? match[1] : null;
    })
    .filter(Boolean);
}

function preflightIosSigning(signingConfig) {
  const keychainPath = resolveDefaultKeychainPath();
  if (keychainPath) {
    log(`Signing preflight keychain: ${keychainPath}`);
  } else {
    log('Signing preflight keychain: default keychain search list');
  }

  for (const candidateKeychain of resolveCodeSignKeychainPaths()) {
    unlockCodeSignKeychain(candidateKeychain);
  }

  const identities = listCodeSigningIdentityNames(keychainPath);
  const hasDistributionIdentity = identities.some(name => name.includes('Apple Distribution'));
  const hasDevelopmentIdentity = identities.some(name => name.includes('Apple Development'));

  if (!identities.length) {
    throw new Error(
      'No valid iOS code-signing identities found. Install/unlock Apple Development and Apple Distribution certificates before deploy.'
    );
  }
  if (!hasDistributionIdentity) {
    throw new Error(
      'No Apple Distribution signing identity found. App Store export/upload cannot complete without it.'
    );
  }
  if (!hasDevelopmentIdentity) {
    log(
      'No Apple Development signing identity found in the selected keychain; archive may use the unsigned fallback before export signing.'
    );
  }

  log(`Signing identities found: ${identities.join(', ')}`);
  if (!signingConfig.hasDistributionProfiles) {
    log(
      'Manual App Store profiles are not available for every target; Xcode automatic export signing will be used.'
    );
  }
}

function plistEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function decodeProvisioningProfile(profilePath) {
  try {
    const output = execSync(`security cms -D -i ${quoteShellArg(profilePath)}`, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return output;
  } catch {
    return null;
  }
}

function readProvisioningProfileValue(profileXml, key) {
  const match = profileXml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`));
  return match ? match[1] : null;
}

function isDistributionProvisioningProfile(profileXml) {
  // Development, Ad Hoc, and App Store profiles can all have get-task-allow=false.
  // App Store profiles are the only distribution profiles that do not embed a
  // device allowlist (or the enterprise ProvisionsAllDevices entitlement).
  return (
    !/<key>get-task-allow<\/key>\s*<true\/>/.test(profileXml) &&
    !/<key>ProvisionedDevices<\/key>\s*<array>/.test(profileXml) &&
    !/<key>ProvisionsAllDevices<\/key>\s*<true\/>/.test(profileXml)
  );
}

function isXcodeManagedProvisioningProfile(profileXml, name) {
  return (
    /<key>IsXcodeManaged<\/key>\s*<true\/>/.test(profileXml) ||
    /^iOS Team (Store )?Provisioning Profile: /.test(name) ||
    /^XC[ :]/.test(name)
  );
}

function profileHasNfcTagReading(xml) {
  const formats = xml.match(/<key>com\.apple\.developer\.nfc\.readersession\.formats<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1] || '';
  return /<string>TAG<\/string>/.test(formats);
}

function profileHasCommunicationNotifications(xml) {
  return /<key>com\.apple\.developer\.usernotifications\.communication<\/key>\s*<true\/>/.test(xml);
}

function findProvisioningProfileDirectories() {
  return [
    path.join(os.homedir(), 'Library', 'Developer', 'Xcode', 'UserData', 'Provisioning Profiles'),
    path.join(os.homedir(), 'Library', 'MobileDevice', 'Provisioning Profiles'),
  ].filter(dir => fs.existsSync(dir));
}

function findDistributionProvisioningProfiles(bundleIds, teamId) {
  const requested = new Set(bundleIds);
  const profiles = {};
  const now = Date.now();
  const identities = spawnSync('security', ['find-identity','-v','-p','codesigning',resolveDefaultKeychainPath()], {encoding:'utf8'});
  if (identities.status !== 0) throw new Error('Signing identity readback failed');
  const localCertificates = new Set([...identities.stdout.matchAll(/([A-F0-9]{40}) "Apple Distribution: [^"]+"/g)].map(m=>m[1].toLowerCase()));
  const pinnedCertificate = (process.env.AGLIT_IOS_DISTRIBUTION_CERTIFICATE_SHA1 || '').trim().toLowerCase();
  if (pinnedCertificate && (!/^[a-f0-9]{40}$/.test(pinnedCertificate) || !localCertificates.has(pinnedCertificate))) {
    throw new Error('Requested distribution certificate is not an installed signing identity');
  }

  for (const dir of findProvisioningProfileDirectories()) {
    for (const fileName of fs.readdirSync(dir)) {
      if (!fileName.endsWith('.mobileprovision')) {
        continue;
      }
      const profilePath = path.join(dir, fileName);
      const profileXml = decodeProvisioningProfile(profilePath);
      if (!profileXml || !isDistributionProvisioningProfile(profileXml)) {
        continue;
      }
      const certificatesXml = profileXml.match(/<key>DeveloperCertificates<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1] || '';
      const profileCertificates = [...certificatesXml.matchAll(/<data>([\s\S]*?)<\/data>/g)].map(m=>crypto.createHash('sha1').update(Buffer.from(m[1].replace(/\s/g,''),'base64')).digest('hex'));
      if (!profileCertificates.some(c=>localCertificates.has(c))) continue;
      // Keep all targets on the explicitly selected existing signer when older
      // profiles for another installed distribution identity remain available.
      if (pinnedCertificate && !profileCertificates.includes(pinnedCertificate)) continue;
      const name = readProvisioningProfileValue(profileXml, 'Name');
      const expirationRaw = profileXml.match(/<key>ExpirationDate<\/key>\s*<date>([^<]+)<\/date>/)?.[1];
      const applicationIdentifier = readProvisioningProfileValue(
        profileXml,
        'application-identifier'
      );
      if (!name || !applicationIdentifier) {
        continue;
      }
      const prefix = `${teamId}.`;
      const bundleId = applicationIdentifier.startsWith(prefix)
        ? applicationIdentifier.slice(prefix.length)
        : applicationIdentifier;
      if (!requested.has(bundleId)) {
        continue;
      }
      // Adding native NFC requires a newly provisioned app profile. Never
      // select an older App Store profile which strips the requested capability.
      if (bundleId === (process.env.APPLE_BUNDLE_ID || 'ai.aglit.mobile')) {
        const appEntitlements = fs.readFileSync(path.join(IOS_PROJECT_PATH, 'AglitAI', 'AglitAI.entitlements'), 'utf8');
        if (appEntitlements.includes('<key>com.apple.developer.nfc.readersession.formats</key>') &&
            !profileHasNfcTagReading(profileXml)) {
          log('Ignoring app profile without the requested NFC tag-reading capability.');
          continue;
        }
        if (appEntitlements.includes('<key>com.apple.developer.usernotifications.communication</key>') &&
            !profileHasCommunicationNotifications(profileXml)) {
          log('Ignoring app profile without the requested communication-notifications capability.');
          continue;
        }
      }
      if (isXcodeManagedProvisioningProfile(profileXml, name)) {
        log(
          `Ignoring Xcode-managed App Store profile for manual export (${bundleId}: ${name}). Export can still use it through automatic signing.`
        );
        continue;
      }
      const expirationTime = Date.parse(expirationRaw);
      if (!Number.isFinite(expirationTime) || expirationTime <= now) {
        continue;
      }
      const existing = profiles[bundleId];
      if (!existing || expirationTime > existing.expirationTime) {
        profiles[bundleId] = {
          name,
          path: profilePath,
          expirationRaw,
          expirationTime,
          certificateFingerprints: profileCertificates.filter(c=>localCertificates.has(c)),
        };
      }
    }
  }

  return profiles;
}

function resolveIosBundleIds(bundleId) {
  return {
    app: bundleId,
    notificationService: `${bundleId}.NotificationServiceV2`,
    ...(bundleId === 'ai.aglit.mobile.staging' ? { notificationContent: `${bundleId}.NotificationContent` } : {}),
    voiceLiveActivity: `${bundleId}.VoiceLiveActivityV2`,
  };
}

function buildProvisioningProfilesPlistEntries(profilesByBundleId) {
  return Object.entries(profilesByBundleId)
    .map(
      ([bundleId, profile]) =>
        `        <key>${plistEscape(bundleId)}</key>\n        <string>${plistEscape(profile.name)}</string>`
    )
    .join('\n');
}

function resolveSigningConfig() {
  const bundleId = process.env.APPLE_BUNDLE_ID || 'ai.aglit.mobile';
  const teamId = process.env.APPLE_TEAM_ID || 'JXF6MR68Q8';
  const requestedStyle = (process.env.IOS_SIGNING_STYLE || 'automatic').toLowerCase();
  if (requestedStyle !== 'automatic') {
    log(
      `IOS_SIGNING_STYLE=${requestedStyle} requested; using automatic signing to avoid Xcode-managed profile errors.`
    );
  }
  const bundleIds = resolveIosBundleIds(bundleId);
  const distributionProfiles = findDistributionProvisioningProfiles(
    Object.values(bundleIds),
    teamId
  );
  const missingDistributionProfileBundleIds = Object.values(bundleIds).filter(
    targetBundleId => !distributionProfiles[targetBundleId]
  );
  if (missingDistributionProfileBundleIds.length === 0) {
    log(
      `Using manual App Store provisioning profiles for export:\n${Object.entries(
        distributionProfiles
      )
        .map(([targetBundleId, profile]) => `- ${targetBundleId}: ${profile.name}`)
        .join('\n')}`
    );
  } else {
    log(
      `Manual App Store export profiles missing for: ${missingDistributionProfileBundleIds.join(', ')}. Export will use automatic signing.`
    );
  }
  const sharedCertificates = missingDistributionProfileBundleIds.length === 0
    ? Object.values(distributionProfiles).reduce((common,p)=>common===null?p.certificateFingerprints:common.filter(c=>p.certificateFingerprints.includes(c)),null)
    : [];
  if (missingDistributionProfileBundleIds.length === 0 && sharedCertificates.length !== 1) throw new Error('Manual export requires one shared installed distribution certificate');
  return {
    distributionCertificate: sharedCertificates[0] || null,
    bundleId,
    teamId,
    signingStyle: 'automatic',
    bundleIds,
    distributionProfiles,
    hasDistributionProfiles: missingDistributionProfileBundleIds.length === 0,
  };
}

function getCurrentVersion() {
  if((process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==undefined||process.env.AGLIT_MOBILE_PACKAGE_SOURCE_COMMIT!==undefined)){
    const source=execFileSync('git',['rev-parse','HEAD'],{cwd:repoRoot,encoding:'utf8',timeout:5000,maxBuffer:65536}).trim();
    return require('../../../scripts/deploy/mobile-release-version.cjs').admittedMobileVersion(repoRoot,source,'ios');
  }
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

// Package CD reserves numbers while the existing heavy build lease is held.
// Apple is authoritative for uploads; the durable local reservation also covers
// failed archives and builds that have not been uploaded yet.
async function reserveFreshBuildNumber(version) {
  const config = resolveAppStoreConnectApiConfig();
  if (!/^\d{1,32}$/.test(config.appId) || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid iOS release identity');
  const major = value => {
    const match = String(value).match(/^([1-9]\d{0,3})(?:\.\d{1,2}){0,2}$/);
    if (!match) throw new Error('Cannot allocate from unsupported CFBundleVersion: ' + value);
    return Number(match[1]);
  };
  let maximum = major(getCurrentBuildNumber());
  let next = appendQuery('/builds', {
    'filter[app]': config.appId, 'filter[preReleaseVersion.platform]': 'IOS', 'filter[preReleaseVersion.version]': version,
    'fields[builds]': 'version', sort: '-uploadedDate', limit: 200,
  });
  for (let page = 0; next; page++) {
    if (page >= 100) throw new Error('App Store build history exceeds bounded allocation');
    const result = await ascRequest(createAppStoreConnectJwt(config), next, { signal: AbortSignal.timeout(20000) });
    if (!Array.isArray(result?.data)) throw new Error('App Store build history is unconfirmed');
    for (const build of result.data) maximum = Math.max(maximum, major(build.attributes?.version));
    next = result.links?.next || null;
    if (next && !next.startsWith(`${ASC_BASE_URL}/builds?`)) throw new Error('Unexpected App Store build history continuation');
  }
  const root = path.join(os.homedir(), '.aglit-ai/pipelines/release-artifacts/ios');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = path.join(root, `build-number-${config.appId}-${version}.json`);
  if (fs.existsSync(file)) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || stat.mode & 0o077) throw new Error('Original iOS build reservation required');
    const prior = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (prior.appId !== config.appId || prior.version !== version || !Number.isInteger(prior.build)) throw new Error('iOS build reservation identity changed');
    maximum = Math.max(maximum, major(prior.build));
  }
  const build = maximum + 1;
  if (build > 9999) throw new Error('iOS integer allocation exhausted; explicit native version update required');
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ appId: config.appId, version, build }) + '\n', { flag: 'wx', mode: 0o600 });
  fs.renameSync(temporary, file);
  log(`Reserved iOS ${version} build ${build}`);
  return build;
}

// CocoaPods owns its dependency cache and refreshes generated integration on
// every archive. --deployment preserves the reviewed dependency resolution.
function prepareIosPods() {
  require('../../../scripts/mobile/prepare-build-source.cjs').prepareBuildSource(repoRoot);
  const env = { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', EXPO_NO_DOTENV: '1' };
  // Ruby startup shares the native workers' low-priority I/O budget. Keep the
  // read-only version probe bounded separately from the dependency installation.
  const pod = require('./ios-pod-command.cjs').iosPodCommand();
  const probeTimeoutMs = 60000, probeStart = process.hrtime.bigint();
  const finishProbe = startStage('mobile-ios', 'pods-version');
  log('Checking pinned CocoaPods 1.16.2 (version probe limit 60000 ms)');
  try {
    if (execFileSync(pod, ['--version'], { env, encoding: 'utf8', timeout: probeTimeoutMs, maxBuffer: 65536, stdio: ['ignore', 'pipe', 'pipe'] }).trim() !== '1.16.2') throw new Error('Pinned CocoaPods version unavailable');
    finishProbe('succeeded');
  } catch (error) {
    finishProbe('failed');
    const elapsedMs = Number((process.hrtime.bigint() - probeStart) / 1000000n);
    throw new Error(`CocoaPods 1.16.2 version probe ${error.code === 'ETIMEDOUT' ? 'timed out' : 'failed'} after ${elapsedMs} ms (limit ${probeTimeoutMs} ms)`);
  }
  const finish = startStage('mobile-ios', 'pods-install');
  try {
    execFileSync(pod, ['install', '--deployment'], { cwd: IOS_PROJECT_PATH, env, stdio: 'inherit', timeout: 3600000 });
    finish('succeeded');
  } catch (error) { finish('failed'); throw error; }
}

function preserveNativeBuildInputs(requireCommitted) {
  const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  const inputs = [INFO_PLIST_PATH, PBXPROJ_PATH, path.join(IOS_PROJECT_PATH, 'Podfile.lock'), APP_JSON_PATH].map(file => {
    const stat = fs.lstatSync(file), original = fs.readFileSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid()) throw new Error('Original native build metadata required');
    if (requireCommitted) {
      const committed = execFileSync('git', ['show', `HEAD:${path.relative(repoRoot, file).split(path.sep).join('/')}`], { cwd: repoRoot });
      if (!original.equals(committed)) throw new Error('Committed native build metadata required');
    }
    return { file, original, expected: original, stat, mode: stat.mode & 0o777 };
  });
  const capture = () => {
    // The completed Pod command may replace project files atomically. Record
    // only its exact owned outputs; later archive/export edits still fail closed.
    for (const input of inputs.slice(0,3)) {
      const stat = fs.lstatSync(input.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid()) throw new Error('Native dependency preparation changed source custody');
      input.stat = stat; input.expected = fs.readFileSync(input.file);
    }
    if (!inputs[2].expected.equals(inputs[2].original)) throw new Error('CocoaPods changed the reviewed Podfile.lock');
  };
  const applyBuildNumber = build => {
    for (const input of inputs.slice(0, 2)) {
      const text = input.expected.toString('utf8');
      const pattern = input.file === INFO_PLIST_PATH
        ? /(<key>CFBundleVersion<\/key>\s*<string>)\d+(<\/string>)/
        : /CURRENT_PROJECT_VERSION = \d+;/g;
      if (!text.match(pattern)) throw new Error('Native build number could not be updated');
      input.expected = Buffer.from(text.replace(pattern, input.file === INFO_PLIST_PATH ? `$1${build}$2` : `CURRENT_PROJECT_VERSION = ${build};`));
      fs.writeFileSync(input.file, input.expected);
    }
  };
  const applyBuildIdentity = (version,build) => {
    if(!/^\d+\.\d+\.\d+$/.test(version))throw new Error('Native marketing version unavailable');
    applyBuildNumber(build);
    for(const input of inputs.slice(0,2)){
      const text=input.expected.toString('utf8');
      const pattern=input.file===INFO_PLIST_PATH
        ? /(<key>CFBundleShortVersionString<\/key>\s*<string>)\d+\.\d+\.\d+(<\/string>)/
        : /MARKETING_VERSION = \d+\.\d+\.\d+;/g;
      if(!text.match(pattern))throw new Error('Native marketing version could not be updated');
      input.expected=Buffer.from(text.replace(pattern,input.file===INFO_PLIST_PATH?`$1${version}$2`:`MARKETING_VERSION = ${version};`));
      fs.writeFileSync(input.file,input.expected);
    }
    const input=inputs[3], app=JSON.parse(input.expected);
    if(!app.expo?.ios)throw new Error('Original Expo native identity required');
    app.expo.version=version;app.expo.ios.buildNumber=String(build);
    input.expected=Buffer.from(JSON.stringify(app,null,2)+'\n');
    fs.writeFileSync(input.file,input.expected);
  };
  const acceptResourceRestoration = restoration => {
    // Only the compiled-resource helper's own atomic Xcodeproj replacement may
    // change this occurrence. Exact expected bytes and both custody ends join.
    const input = inputs.find(input => input.file === PBXPROJ_PATH);
    const row = restoration.find(row => row.file === PBXPROJ_PATH);
    const same = (a, b) => ['ino', 'dev', 'mode', 'uid'].every(key => a[key] === b[key]);
    const stat = fs.lstatSync(input.file);
    if (!row || !same(row.before, input.stat) || !same(row.after, stat) ||
        !stat.isFile() || stat.isSymbolicLink() || stat.uid !== input.stat.uid || stat.mode !== input.stat.mode || stat.dev !== input.stat.dev ||
        !row.original.equals(input.expected) || !fs.readFileSync(input.file).equals(input.expected)) throw new Error('Native resource restoration changed source custody');
    input.stat = stat;
  };
  const restore = () => {
    if (execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim() !== source) throw new Error('Source changed; native metadata preserved for inspection');
    for (const input of inputs) {
      const stat = fs.lstatSync(input.file), bytes = fs.readFileSync(input.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.ino !== input.stat.ino || stat.dev !== input.stat.dev || stat.mode !== input.stat.mode || stat.uid !== input.stat.uid ||
          !bytes.equals(input.original) && !bytes.equals(input.expected)) throw new Error('Native metadata changed outside this build; preserved for inspection');
    }
    for (const input of inputs) { fs.writeFileSync(input.file, input.original); fs.chmodSync(input.file, input.mode); }
  };
  return { capture, applyBuildNumber, applyBuildIdentity, acceptResourceRestoration, restore };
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

  // Update CURRENT_PROJECT_VERSION in project.pbxproj for all targets (including NotificationService extension)
  // This ensures extension build number matches app build number (required by Apple)
  let pbxproj = fs.readFileSync(PBXPROJ_PATH, 'utf8');
  pbxproj = pbxproj.replace(
    /CURRENT_PROJECT_VERSION = \d+;/g,
    `CURRENT_PROJECT_VERSION = ${newBuild};`
  );
  fs.writeFileSync(PBXPROJ_PATH, pbxproj);

  success(`Build number incremented to ${newBuild}`);
  return newBuild;
}

function updateXcodeMarketingVersion(version) {
  log(`Updating MARKETING_VERSION in Xcode project to ${version}...`);

  const pbxproj = fs.readFileSync(PBXPROJ_PATH, 'utf8');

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
  const infoPlist = fs.readFileSync(INFO_PLIST_PATH, 'utf8');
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

function getImageAlphaState(imagePath) {
  const output = run(`sips -g hasAlpha "${imagePath}"`, { silent: true });
  const match = output.match(/hasAlpha:\s*(yes|no)/i);
  if (!match) {
    throw new Error(`Could not determine alpha channel state for ${imagePath}`);
  }
  return match[1].toLowerCase();
}

function syncIosAppIcon() {
  log('Syncing dedicated iOS app icon into native asset catalog...');

  if (!fs.existsSync(IOS_ICON_SOURCE_PATH)) {
    error(`Missing iOS icon source at ${IOS_ICON_SOURCE_PATH}`);
    throw new Error('iOS app icon validation failed');
  }

  const sourceAlphaState = getImageAlphaState(IOS_ICON_SOURCE_PATH);
  if (sourceAlphaState !== 'no') {
    error(
      `iOS icon source still has an alpha channel: ${IOS_ICON_SOURCE_PATH}. Regenerate it as an opaque 1024x1024 PNG before deploying.`
    );
    throw new Error('iOS app icon validation failed');
  }

  fs.copyFileSync(IOS_ICON_SOURCE_PATH, IOS_APP_ICON_PATH);

  const destinationAlphaState = getImageAlphaState(IOS_APP_ICON_PATH);
  if (destinationAlphaState !== 'no') {
    error(`Native iOS app icon still has an alpha channel after sync: ${IOS_APP_ICON_PATH}`);
    throw new Error('iOS app icon validation failed');
  }

  success('Native iOS app icon synchronized');
}

function cleanBuild(derived) {
  log('Cleaning previous builds...');
  // Use the installed iPhoneOS SDK; some Xcode installs reject generic iOS destinations.
  run(
    withLowResourceXcode(
      xcodebuildCommand(
        `clean ${process.env.AGLIT_IOS_PROJECT_ARCHIVE === '1' ? '-project AglitAI.xcodeproj -target AglitAI' : `-workspace ${WORKSPACE} -scheme ${SCHEME}`} -configuration Release -sdk iphoneos ${process.env.AGLIT_IOS_PROJECT_ARCHIVE === '1' ? projectArchiveBuildPaths(derived) : `-derivedDataPath ${quoteShellArg(derived)}`}`
      )
    ),
    {
      cwd: IOS_PROJECT_PATH,
    }
  );
}

function resolveUnsignedArchiveIdentifierPrefix(signingConfig, { readProfile = decodeProvisioningProfile } = {}) {
  // An unsigned archive has no signing-derived AppIdentifierPrefix. Export
  // signing does not re-expand Info.plist, so obtain it from the actual profiles
  // rather than assuming the team ID is also the keychain prefix.
  const prefixes = Object.values(signingConfig.bundleIds).map(bundleId => {
    const profile = signingConfig.distributionProfiles[bundleId];
    const xml = profile && readProfile(profile.path);
    const identifier = xml && readProvisioningProfileValue(xml, 'application-identifier');
    const suffix = `.${bundleId}`;
    if (!identifier || !identifier.endsWith(suffix)) {
      throw new Error(`Unsigned archive requires an exact provisioning profile for ${bundleId}`);
    }
    const prefix = identifier.slice(0, -bundleId.length);
    if (!/^[A-Z0-9]+\.$/.test(prefix)) {
      throw new Error(`Invalid provisioning profile application prefix for ${bundleId}`);
    }
    return prefix;
  });
  if (!prefixes.length || new Set(prefixes).size !== 1) {
    throw new Error('Unsigned archive provisioning profiles have inconsistent application prefixes');
  }
  return prefixes[0];
}

function assertNotificationKeychainAccess({ appPrefix, extensionPrefix, appEntitlements, extensionEntitlements, bundleId, extensionSuffix = 'NotificationServiceV2' }) {
  const appGroup = `group.${bundleId}.shared`;
  const applicationIdentifier = appEntitlements['application-identifier'];
  const suffix = `.${bundleId}`;
  const expectedPrefix = typeof applicationIdentifier === 'string' && applicationIdentifier.endsWith(suffix)
    ? applicationIdentifier.slice(0, -bundleId.length)
    : '';
  const normalized = prefix => typeof prefix === 'string' && /^[A-Z0-9]+\.?$/.test(prefix)
    ? `${prefix.replace(/\.$/, '')}.`
    : '';
  const accessGroup = `${expectedPrefix}${appGroup}`;
  if (
    !expectedPrefix || normalized(appPrefix) !== expectedPrefix ||
    normalized(extensionPrefix) !== expectedPrefix ||
    !appEntitlements['keychain-access-groups']?.includes(accessGroup) ||
    !extensionEntitlements['keychain-access-groups']?.includes(accessGroup) ||
    extensionEntitlements['application-identifier'] !== `${expectedPrefix}${bundleId}.${extensionSuffix}`
  ) {
    throw new Error('Exported IPA AppIdentifierPrefix does not resolve to the signed shared keychain group');
  }
}

let nativeComputerBuildArgs = '';
function prepareNativeComputerLibraries() {
  log('Preparing pinned on-device Codex, browser and OAuth libraries...');
  nativeComputerBuildArgs = require('../../../scripts/mobile/device-native-inputs.cjs')
    .prepareDeviceNativeInputs(repoRoot).map(quoteShellArg).join(' ');
}

function buildArchiveCommand(archivePath, signingConfig, mode, derived, cacheSettings) {
  const xcodeAuthArgs = buildXcodeAuthenticationArgs();
  const quotedArchivePath = quoteShellArg(archivePath);
  // Metro indexes canonical paths; Xcode can resolve /private/tmp through /tmp.
  const entryFile = fs.realpathSync(
    process.env.ENTRY_FILE || path.join(__dirname, '..', 'index.js')
  );
  const commonArgs = xcodebuildCommand(`archive \
      -workspace ${WORKSPACE} -scheme ${SCHEME} \
      -configuration Release \
      -archivePath ${quotedArchivePath} \
      -derivedDataPath ${quoteShellArg(derived)} \
      -sdk iphoneos \
      COMPILER_INDEX_STORE_ENABLE=NO \
      CLANG_INDEX_STORE_ENABLE=NO \
      APS_ENVIRONMENT=production \
      ENTRY_FILE=${quoteShellArg(entryFile)} \
      DEVELOPMENT_TEAM=${signingConfig.teamId} ${nativeComputerBuildArgs} ${cacheSettings}`);

  if (mode === 'unsigned') {
    return `${commonArgs} \
      AppIdentifierPrefix=${quoteShellArg(resolveUnsignedArchiveIdentifierPrefix(signingConfig))} \
      CODE_SIGNING_ALLOWED=NO \
      CODE_SIGNING_REQUIRED=NO \
      CODE_SIGN_IDENTITY=`;
  }

  const xcodeCodeSignArgs = resolveXcodeCodeSignArgs();
  return `${commonArgs} \
      CODE_SIGN_STYLE=Automatic \
      ${xcodeCodeSignArgs} \
      -allowProvisioningUpdates \
      ${xcodeAuthArgs}`;
}

function projectArchiveBuildPaths(derived) {
  // Pods append their own module directory to CONFIGURATION_BUILD_DIR. A global
  // override flattens it and breaks Expo's generated module-map search paths.
  return `SYMROOT=${quoteShellArg(path.join(derived, 'Build', 'Products'))} OBJROOT=${quoteShellArg(path.join(derived, 'Build', 'Intermediates.noindex'))} ARCHS=arm64 ONLY_ACTIVE_ARCH=NO`;
}

// The normal package release command shares the validated device resources
// already used by unsigned builds. Native code and signing are rebuilt normally.
function prepareCompiledIosResources() {
  const helper = require('../../../scripts/deploy/ios-compiled-resources.cjs');
  const manifestPath = process.env.AGLIT_IOS_COMPILED_RESOURCES_MANIFEST ||
    path.join(os.homedir(), '.aglit-ai/pipelines/release-artifacts/ios-compiled-resources/current/manifest.json');
  if (!path.isAbsolute(manifestPath)) throw new Error('Absolute compiled resource cache required');
  if (!fs.existsSync(manifestPath)) return null;
  const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  const receipt = helper.readCompiledResources(repoRoot, source, manifestPath);
  if (!receipt) return null;
  const names = ['AglitAI.xcodeproj/project.pbxproj', 'AglitAI/Info.plist', 'Pods/Pods.xcodeproj/project.pbxproj'];
  const read = file => {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid()) {
      throw new Error('Original native resource inputs required');
    }
    return fs.readFileSync(file);
  };
  const inputs = names.map(name => {
    const file = path.join(IOS_PROJECT_PATH, name);
    return { file, original: read(file), before: fs.lstatSync(file) };
  });
  const manifest = helper.applyCompiledResources(repoRoot, source, receipt, process.env);
  for (const input of inputs) { input.applied = read(input.file); input.appliedStat = fs.lstatSync(input.file); }
  let restored = false;
  return {
    verify(archivePath) {
      if (JSON.stringify(helper.readCompiledResources(repoRoot, source, receipt.manifest)) !== JSON.stringify(receipt)) {
        throw new Error('Compiled resource receipt changed during archive');
      }
      const application = path.join(archivePath, 'Products/Applications/AglitAI.app');
      for (const [name, expected] of Object.entries(manifest.files)) {
        const actual = crypto.createHash('sha256').update(read(path.join(application, name))).digest('hex');
        if (actual !== expected) throw new Error('Archived compiled resource changed: ' + name);
      }
      return { source, ...receipt };
    },
    restore() {
      if (restored) return;
      if (inputs.some(input => {
        const stat = fs.lstatSync(input.file);
        return ['ino', 'dev', 'mode', 'uid'].some(key => stat[key] !== input.appliedStat[key]) || !read(input.file).equals(input.applied);
      })) {
        throw new Error('Native resource inputs changed after preparation; checkout preserved');
      }
      for (const input of inputs) fs.writeFileSync(input.file, input.original);
      restored = true;
      return inputs.map(input => ({ file: input.file, before: input.before, after: fs.lstatSync(input.file), original: input.original }));
    },
  };
}

function buildArchive(exportPath, signingConfig, { clean = false, nativeInputs } = {}) {
  require('../../../scripts/mobile/ios-scene-lifecycle.cjs').validateSource({ iosRoot: IOS_PROJECT_PATH, kind: 'production' });
  if (fs.readdirSync(exportPath).some(name => name !== '.aglit-release-output.json')) {
    throw new Error('Archive output is not empty; select a new --output-dir');
  }
  const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  const compiledResources = require('../../../scripts/deploy/ios-compiled-resources.cjs').readCompiledResources(repoRoot, source);
  const cache = require('./ios-native-compiler-cache.cjs').acquireCompilerCache(IOS_PROJECT_PATH, process.env, compiledResources);
  const previousProjectArchive = process.env.AGLIT_IOS_PROJECT_ARCHIVE;
  let resources;
  try {
    require('../../../scripts/mobile/prepare-build-source.cjs').prepareBuildSource(repoRoot, { bundleOutput: path.join(exportPath, 'bundle-preflight') });
    syncIosAppIcon();
    resources = prepareCompiledIosResources();
    if (resources) process.env.AGLIT_IOS_PROJECT_ARCHIVE = '1';
    if (clean) cleanBuild(cache.directory);
    const archive = buildArchiveWithCache(exportPath, signingConfig, cache);
    require('../../../scripts/mobile/ios-scene-lifecycle.cjs').validateArchive({ appPath: path.join(archive, 'Products/Applications/AglitAI.app'), expectedBundleId: 'ai.aglit.mobile', expectedVersion: getCurrentVersion(), expectedBuild: getCurrentBuildNumber(), kind: 'production' });
    if (resources) {
      const receipt = resources.verify(archive);
      fs.writeFileSync(path.join(exportPath, 'compiled-resources.json'), JSON.stringify(receipt) + '\n', { flag: 'wx', mode: 0o600 });
      const restoration = resources.restore();
      nativeInputs?.acceptResourceRestoration(restoration);
    }
    cache.close();
    return archive;
  } catch (error) {
    try {
      const restoration = resources?.restore();
      if (restoration) nativeInputs?.acceptResourceRestoration(restoration);
    } catch (guard) { console.error(guard.message); }
    try { cache.closeAfterFailure(); } catch (guard) { console.error(guard.message); }
    throw error;
  } finally {
    if (previousProjectArchive === undefined) delete process.env.AGLIT_IOS_PROJECT_ARCHIVE;
    else process.env.AGLIT_IOS_PROJECT_ARCHIVE = previousProjectArchive;
  }
}

function buildArchiveWithCache(exportPath, signingConfig, cache) {
  const { directory: derived, requiredComponents } = cache;
  const cacheSettings = cache.nativeCacheArguments().map(quoteShellArg).join(' ');
  log('Building iOS archive...');
  log('This may take several minutes...');

  const archivePath = path.join(exportPath, `${SCHEME}.xcarchive`);
  const logsDir = path.join(exportPath, 'logs');
  // Fresh exclusively reserved output only; never delete prior signed artifacts.
  if (fs.readdirSync(exportPath).some(name => !['.aglit-release-output.json', 'bundle-preflight'].includes(name))) {
    throw new Error('Archive output is not empty; select a new --output-dir');
  }
  fs.mkdirSync(logsDir, { mode: 0o700 });
  fs.writeFileSync(path.join(logsDir, 'required-components.json'), JSON.stringify(requiredComponents) + '\n', { flag: 'wx', mode: 0o600 });

  if (process.env.AGLIT_IOS_PROJECT_ARCHIVE === '1') {
    // A project target uses the installed device SDK without scheme destination
    // discovery. Build the workspace's CocoaPods aggregate into the exact same
    // product directory first. Validated compiled resources avoid asset compilation;
    // otherwise component admission requires an available asset compiler runtime.
    run(withLowResourceXcode(xcodebuildCommand(`build -project Pods/Pods.xcodeproj -target Pods-AglitAI -configuration Release -sdk iphoneos ${projectArchiveBuildPaths(derived)} ${cacheSettings} COMPILER_INDEX_STORE_ENABLE=NO CLANG_INDEX_STORE_ENABLE=NO`)), { cwd: IOS_PROJECT_PATH });
    if (!signingConfig.hasDistributionProfiles) throw new Error('Device-product archive requires exact local App Store profiles');
    const entryFile = fs.realpathSync(process.env.ENTRY_FILE || path.join(__dirname, '..', 'index.js'));
    const result = runWithLog(withLowResourceXcode(xcodebuildCommand(`build -project AglitAI.xcodeproj -target AglitAI -configuration Release -sdk iphoneos ${projectArchiveBuildPaths(derived)} ${cacheSettings} CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY= COMPILER_INDEX_STORE_ENABLE=NO CLANG_INDEX_STORE_ENABLE=NO APS_ENVIRONMENT=production AppIdentifierPrefix=${quoteShellArg(resolveUnsignedArchiveIdentifierPrefix(signingConfig))} DEVELOPMENT_TEAM=${signingConfig.teamId} ENTRY_FILE=${quoteShellArg(entryFile)} ${nativeComputerBuildArgs}`)), {
      cwd: IOS_PROJECT_PATH, logPath: path.join(logsDir, 'archive-device-build.log'),
    });
    if (!result.ok) { reportXcodeFailure(result, 'Device product build'); throw new Error('iOS device product build failed'); }
    require('./ios-device-product-archive.cjs').assembleDeviceProductArchive(
      path.join(derived, 'Build/Products/Release-iphoneos'), archivePath, getCurrentVersion(), getCurrentBuildNumber()
    );
    signImportedArchive(archivePath, exportPath, signingConfig);
    success('Device-product archive created and signed successfully');
    return archivePath;

  }

  // Try the normal signed archive first. If Xcode hits a keychain CodeSign failure,
  // retry with an unsigned archive and let exportArchive perform App Store signing.
  const signedResult = runWithLog(
    withLowResourceXcode(buildArchiveCommand(archivePath, signingConfig, 'signed', derived, cacheSettings)),
    {
      cwd: IOS_PROJECT_PATH,
      logPath: path.join(logsDir, 'archive-signed.log'),
    }
  );

  if (signedResult.ok) {
    success('Archive created successfully');
    return archivePath;
  }

  if (!isRecoverableArchiveSigningFailure(signedResult.output, signingConfig.hasDistributionProfiles)) {
    reportXcodeFailure(signedResult, 'Signed archive');
    throw new Error('Signed iOS archive failed');
  }

  reportXcodeFailure(signedResult, 'Signed archive');
  log(
    'Archive signing failed; retrying with unsigned archive for export-time signing.'
  );
  if (fs.existsSync(archivePath)) {
    fs.renameSync(archivePath, path.join(exportPath, `${SCHEME}-signed-failed-${crypto.randomUUID()}.xcarchive`));
  }

  const unsignedResult = runWithLog(
    withLowResourceXcode(buildArchiveCommand(archivePath, signingConfig, 'unsigned', derived, cacheSettings)),
    {
      cwd: IOS_PROJECT_PATH,
      logPath: path.join(logsDir, 'archive-unsigned.log'),
    }
  );

  if (!unsignedResult.ok) {
    reportXcodeFailure(unsignedResult, 'Unsigned archive fallback');
    throw new Error('Unsigned iOS archive fallback failed');
  }

  // Export preserves the archive's entitlements; an unsigned fallback has none.
  // Apply the existing source/profile-validated signing path before export.
  signImportedArchive(archivePath, exportPath, signingConfig);
  success('Archive created and signed successfully after unsigned fallback');
  return archivePath;
}

async function validateImportedUnsignedArchive(input, exportPath, version, build) {
  const archive = path.resolve(input), stat = fs.lstatSync(archive);
  const proof = JSON.parse(fs.readFileSync(path.join(path.dirname(archive),'provenance.json'),'utf8'));
  const local = proof.compiler === 'local-xcode';
  const expected = path.join(path.dirname(exportPath),local?'native/unpacked/AglitAI.xcarchive':'cloud/unpacked/AglitAI.xcarchive');
  const authorization = await authorizePipelineRelease();
  const nativeSource = authorization?.resume?.source || process.env.AGLIT_DEPLOY_SOURCE_REVISION;
  if (archive !== expected || proof.source !== nativeSource || proof.version !== version || String(proof.build) !== String(build) || !stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(archive) !== archive || fs.existsSync(path.join(archive,'Products/Applications/AglitAI.app/_CodeSignature'))) {
    throw new Error('A canonical source-bound unsigned device archive is required');
  }
  if (local) {
    const receipt = JSON.parse(fs.readFileSync(path.join(path.dirname(exportPath),'native/compile-completed.json'),'utf8'));
    const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
    const app = path.join(archive,'Products/Applications/AglitAI.app');
    const info = JSON.parse(execFileSync('plutil',['-convert','json','-o','-',path.join(app,'Info.plist')],{encoding:'utf8'}));
    const resume = authorization?.resume;
    const originalRun = resume?.compiler === 'local-xcode' ? resume.archiveOwnerJobId || resume.targetJobId : receipt.runId;
    if (resume?.compiler === 'local-xcode' && (receipt.resumedFromRunId !== originalRun || receipt.archiveSha256 !== resume.archiveSha256 || receipt.reused !== true)) throw Error('Local resume receipt differs from authorization');
    if (receipt.purpose !== 'release' || receipt.compiler !== 'local-xcode' || receipt.runId !== process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID || proof.runId !== originalRun || receipt.source !== nativeSource || receipt.version !== version || String(receipt.build) !== String(build) || receipt.proofSha256 !== hash(fs.readFileSync(path.join(path.dirname(archive),'provenance.json'))) || typeof info.CFBundleExecutable !== 'string' || path.basename(info.CFBundleExecutable) !== info.CFBundleExecutable || hash(fs.readFileSync(path.join(app,info.CFBundleExecutable))) !== proof.binarySha256) throw Error('Local unsigned archive admission failed');
  }
  return archive;
}

function signImportedArchive(archivePath, exportPath, signingConfig, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key => key !== 'iosProjectPath')) throw new Error('Explicit signing source options required');
  const iosProjectPath = options.iosProjectPath ?? IOS_PROJECT_PATH;
  if (typeof iosProjectPath !== 'string' || !path.isAbsolute(iosProjectPath) || fs.realpathSync(iosProjectPath) !== iosProjectPath) throw new Error('Canonical iOS entitlement source required');
  if (!signingConfig.hasDistributionProfiles || !signingConfig.distributionCertificate) throw new Error('Imported archive requires exact local signing profiles');
  const app = path.join(archivePath,'Products/Applications/AglitAI.app');
  if (!['ai.aglit.mobile', 'ai.aglit.mobile.dev', 'ai.aglit.mobile.staging'].includes(signingConfig.bundleId)) throw new Error('Explicit admitted mobile signing identity required');
  const targets = [
    {bundle:signingConfig.bundleId + '.NotificationServiceV2',app:path.join(app,'PlugIns/NotificationService.appex'),source:path.join(iosProjectPath,'NotificationService/NotificationService.entitlements')},
    ...(signingConfig.bundleId === 'ai.aglit.mobile.staging' ? [
        {bundle:signingConfig.bundleId + '.NotificationContent',app:path.join(app,'PlugIns/NotificationContent.appex'),source:path.join(iosProjectPath,'NotificationContent/NotificationContent.entitlements')},
    ] : []),
    {bundle:signingConfig.bundleId + '.VoiceLiveActivityV2',app:path.join(app,'PlugIns/VoiceLiveActivity.appex'),source:path.join(iosProjectPath,'VoiceLiveActivity/VoiceLiveActivity.entitlements')},
    {bundle:signingConfig.bundleId,app,source:path.join(iosProjectPath,'AglitAI/AglitAI.entitlements')},
  ];
  const prefix = resolveUnsignedArchiveIdentifierPrefix(signingConfig);
  const prepare = `import sys,json,plistlib,subprocess,pathlib,fnmatch,shutil
r=json.loads(sys.argv[1]); p=pathlib.Path(r['app']); info=p/'Info.plist'
i=plistlib.loads(info.read_bytes())
if i.get('CFBundleIdentifier')!=r['bundle']: raise ValueError('Unexpected imported signing target')
profile=plistlib.loads(subprocess.check_output(['security','cms','-D','-i',r['profile']],stderr=subprocess.DEVNULL)); allowed=profile['Entitlements']
e=plistlib.loads(pathlib.Path(r['source']).read_text().replace('$(AppIdentifierPrefix)',r['prefix']).encode())
e.update({'application-identifier':r['prefix']+r['bundle'],'com.apple.developer.team-identifier':r['team'],'get-task-allow':False,'beta-reports-active':True})
def admits(value,rule):
 if isinstance(value,list): return all(any(admits(v,a) for a in (rule if isinstance(rule,list) else [rule])) for v in value)
 if isinstance(value,str) and isinstance(rule,str): return fnmatch.fnmatchcase(value,rule)
 return value==rule
if any(k not in allowed or not admits(v,allowed[k]) for k,v in e.items()): raise ValueError('Source entitlement not allowed by exact profile')
i['AppIdentifierPrefix']=r['prefix']; info.write_bytes(plistlib.dumps(i))
shutil.copyfile(r['profile'],p/'embedded.mobileprovision')
pathlib.Path(r['entitlements']).write_bytes(plistlib.dumps(e))
`;
  for (const target of targets) {
    target.entitlements = path.join(exportPath,`${target.bundle}.signing.plist`);
    execFileSync('python3',['-c',prepare,JSON.stringify({...target,entitlements:target.entitlements,profile:signingConfig.distributionProfiles[target.bundle].path,prefix,team:signingConfig.teamId})],{stdio:['ignore','pipe','pipe']});
  }
  const certificate = signingConfig.distributionCertificate;
  const keychain = resolveDefaultKeychainPath();
  // Native compilation can outlast the keychain's automatic locking interval.
  unlockCodeSignKeychain(keychain);
  const sign = (target,entitlements) => {
    const args = ['--force','--sign',certificate,'--keychain',keychain,'--generate-entitlement-der'];
    if (entitlements) args.push('--entitlements',entitlements);
    args.push(target);
    execFileSync('codesign',args,{stdio:['ignore','pipe','pipe'],timeout:120000});
  };
  // Sign nested code first; never apply app entitlements to embedded libraries.
  const frameworks = path.join(app,'Frameworks');
  const nested=[];
  function visit(dir) {
    for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
      const file=path.join(dir,entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) { visit(file); if(entry.name.endsWith('.framework'))nested.push(file); }
      else if(entry.name.endsWith('.dylib'))nested.push(file);
    }
  }
  if(fs.existsSync(frameworks))visit(frameworks);
  for(const file of nested)sign(file);
  for(const target of targets)sign(target.app,target.entitlements);
  execFileSync('codesign',['--verify','--deep','--strict',app],{stdio:['ignore','pipe','pipe']});
  log('Imported archive signed locally with source entitlements and exact provisioning profiles.');
}

function exportArchive(archivePath, exportPath, signingConfig, expectedIdentity, {internalOnly = false, allowProvisioningUpdates = true} = {}) {
  if (typeof internalOnly !== 'boolean' || typeof allowProvisioningUpdates !== 'boolean') throw new Error('Explicit iOS export policy required');
  log('Exporting IPA for App Store...');
  const manualProfileEntries = signingConfig.hasDistributionProfiles
    ? buildProvisioningProfilesPlistEntries(signingConfig.distributionProfiles)
    : '';

  // Create export options plist for App Store distribution
  const exportOptionsPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>method</key>
    <string>app-store-connect</string>
    <key>teamID</key>
    <string>${signingConfig.teamId}</string>
    <key>signingStyle</key>
    <string>${signingConfig.hasDistributionProfiles ? 'manual' : 'automatic'}</string>
${
  signingConfig.hasDistributionProfiles
    ? `    <key>signingCertificate</key>
    <string>${signingConfig.distributionCertificate}</string>
    <key>provisioningProfiles</key>
    <dict>
${manualProfileEntries}
    </dict>`
    : ''
}

${internalOnly ? '    <key>testFlightInternalTestingOnly</key>\n    <true/>' : ''}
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

  const xcodeAuthArgs = allowProvisioningUpdates ? buildXcodeAuthenticationArgs() : '';
  const xcodeCodeSignArgs = resolveXcodeCodeSignArgs();

  run(
    withLowResourceXcode(
      xcodebuildCommand(
        `-exportArchive \
      -archivePath "${archivePath}" \
      -exportPath "${exportPath}" \
      -exportOptionsPlist "${exportOptionsPlistPath}" \
      ${xcodeCodeSignArgs} \
      ${allowProvisioningUpdates ? '-allowProvisioningUpdates' : ''} \
      ${xcodeAuthArgs}`
      )
    ),
    { cwd: IOS_PROJECT_PATH }
  );

  const ipaPath = path.join(exportPath, `${SCHEME}.ipa`);
  const identity=assertExportedIpaApnsEnvironment(ipaPath);
  if(expectedIdentity&&(identity.version!==expectedIdentity.version||String(identity.build)!==String(expectedIdentity.build)))throw new Error('Exported IPA differs from its admitted native version');
  success(`IPA exported: ${ipaPath}`);
  return ipaPath;
}

function assertExportedIpaApnsEnvironment(ipaPath) {
  const inspectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-ios-export-'));
  try {
    const unzipResult = spawnSync('unzip', ['-q', ipaPath, '-d', inspectRoot], {
      encoding: 'utf8',
    });
    if (unzipResult.status !== 0) {
      throw new Error(`Unable to inspect exported IPA: ${unzipResult.stderr || 'unzip failed'}`);
    }

    const appPath = path.join(inspectRoot, 'Payload', `${SCHEME}.app`);
    const infoPlistPath = path.join(appPath, 'Info.plist');
    const plistEnvironment = spawnSync(
      'plutil',
      ['-extract', 'AglitAPNsEnvironment', 'raw', infoPlistPath],
      { encoding: 'utf8' }
    ).stdout?.trim();
    const codeSignResult = spawnSync('codesign', ['-d', '--entitlements', ':-', appPath], {
      encoding: 'utf8',
    });
    const signedEntitlements = `${codeSignResult.stdout || ''}\n${codeSignResult.stderr || ''}`;
    const nfcFormats = signedEntitlements.match(/<key>com\.apple\.developer\.nfc\.readersession\.formats<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1] || '';
    if (fs.readFileSync(path.join(IOS_PROJECT_PATH,'AglitAI/AglitAI.entitlements'),'utf8').includes('com.apple.developer.nfc.readersession.formats') && !/<string>TAG<\/string>/.test(nfcFormats)) {
      throw new Error('Exported IPA is missing the requested NFC tag-reading entitlement');
    }
    const entitlementEnvironment = signedEntitlements.match(
      /<key>aps-environment<\/key>\s*<string>(development|production)<\/string>/
    )?.[1];

    if (plistEnvironment !== 'production' || entitlementEnvironment !== 'production') {
      throw new Error(
        `Exported IPA APNs environment mismatch: plist=${plistEnvironment || 'missing'} entitlement=${entitlementEnvironment || 'missing'}`
      );
    }

    const readPlistValue = (plistPath, key) => {
      const result = spawnSync('plutil', ['-extract', key, 'raw', plistPath], {
        encoding: 'utf8',
      });
      if (result.status !== 0) {
        throw new Error(`Exported IPA is missing ${key} in ${path.basename(plistPath)}`);
      }
      return result.stdout.trim();
    };
    const readSignedEntitlements = (signedPath, signedResult) => {
      const result =
        signedResult ??
        spawnSync('codesign', ['-d', '--entitlements', ':-', signedPath], {
          encoding: 'utf8',
        });
      if (result.status !== 0 || !result.stdout?.trim()) {
        throw new Error(`Exported IPA has no readable signature for ${path.basename(signedPath)}`);
      }
      const converted = spawnSync('plutil', ['-convert', 'json', '-o', '-', '-'], {
        input: result.stdout,
        encoding: 'utf8',
      });
      if (converted.status !== 0) {
        throw new Error(`Exported IPA has invalid entitlements for ${path.basename(signedPath)}`);
      }
      return JSON.parse(converted.stdout);
    };

    const appVersion = readPlistValue(infoPlistPath, 'CFBundleVersion');
    const bundleId = process.env.APPLE_BUNDLE_ID || 'ai.aglit.mobile';
    const appEntitlements = readSignedEntitlements(appPath, codeSignResult);
    const appPrefix = readPlistValue(infoPlistPath, 'AppIdentifierPrefix');
    const appGroup = `group.${bundleId}.shared`;
    for (const { name, suffix, point } of [
      { name: 'NotificationService', suffix: 'NotificationServiceV2', point: 'com.apple.usernotifications.service' },
      ...(bundleId === 'ai.aglit.mobile.staging' ? [
        { name: 'NotificationContent', suffix: 'NotificationContent', point: 'com.apple.usernotifications.content-extension' },
      ] : []),
    ]) {
      const extensionPath = path.join(appPath, 'PlugIns', `${name}.appex`);
      const extensionInfoPath = path.join(extensionPath, 'Info.plist');
      if (!fs.existsSync(extensionInfoPath) || !fs.existsSync(path.join(extensionPath, name))) {
        throw new Error(`Exported IPA is missing ${name}`);
      }
      if (readPlistValue(extensionInfoPath, 'CFBundleVersion') !== appVersion ||
          readPlistValue(extensionInfoPath, 'NSExtension.NSExtensionPointIdentifier') !== point ||
          readPlistValue(extensionInfoPath, 'CFBundleIdentifier') !== `${bundleId}.${suffix}`) {
        throw new Error(`Exported IPA ${name} metadata does not match the app`);
      }
      const extensionEntitlements = readSignedEntitlements(extensionPath);
      assertNotificationKeychainAccess({
        appPrefix,
        extensionPrefix: readPlistValue(extensionInfoPath, 'AppIdentifierPrefix'),
        appEntitlements,
        extensionEntitlements,
        bundleId,
        extensionSuffix: suffix,
      });
      if (!extensionEntitlements['com.apple.security.application-groups']?.includes(appGroup)) {
        throw new Error(`Exported IPA ${name} cannot access the shared app group`);
      }
      const verified = spawnSync('codesign', ['--verify', '--strict', extensionPath], { encoding: 'utf8' });
      if (verified.status !== 0) {
        throw new Error(`Exported IPA ${name} signature verification failed`);
      }
    }
    const artifactBundleId = readPlistValue(infoPlistPath, 'CFBundleIdentifier');
    const version = readPlistValue(infoPlistPath, 'CFBundleShortVersionString');
    if (artifactBundleId !== bundleId || !/^\d+\.\d+\.\d+$/.test(version) || !/^\d+$/.test(appVersion)) {
      throw new Error('Exported IPA app identity or version is invalid');
    }
    require('../../../scripts/mobile/ios-scene-lifecycle.cjs').validateArchive({ appPath, expectedBundleId: artifactBundleId, expectedVersion: version, expectedBuild: appVersion, kind: artifactBundleId === 'ai.aglit.mobile.dev' ? 'development' : artifactBundleId === 'ai.aglit.mobile.staging' ? 'staging' : 'production' });
    return { bundleId: artifactBundleId, version, build: appVersion };
  } finally {
    fs.rmSync(inspectRoot, { recursive: true, force: true });
  }
}

async function uploadToAppStore(ipaPath) {
  // Also validate upload-only artifacts, including externally re-signed IPAs.
  const artifact = assertExportedIpaApnsEnvironment(ipaPath);
  require('./resolve-xcode.cjs').selectXcode();
  log('Uploading to App Store Connect...');

  const ascUploadConfig = resolveAppStoreConnectUploadConfig();
  const appStoreConnectAppId = process.env.ASC_APP_ID || process.env.APP_STORE_CONNECT_APP_ID;
  // Cloud builds may advance their build number without rewriting this checkout.
  const { bundleId, version, build } = artifact;
  if (appStoreConnectAppId) {
    if (!/^\d{1,32}$/.test(appStoreConnectAppId)) throw new Error('Invalid App Store Connect upload app ID');
    const config = resolveAppStoreConnectApiConfig();
    const app = await ascRequest(createAppStoreConnectJwt(config), `/apps/${appStoreConnectAppId}`);
    if (app?.data?.id !== appStoreConnectAppId || app.data.attributes?.bundleId !== bundleId) {
      throw new Error('App Store Connect upload app does not match the signed artifact bundle ID');
    }
  }
  if (ascUploadConfig) {
    await authorizePipelineRelease();
    log(`Using App Store Connect API key upload auth (key=${ascUploadConfig.keyId})`);
    if (appStoreConnectAppId) {
      await runUploadCommand(
        `xcrun altool --upload-package "${ipaPath}" \
          --platform ios \
          --apple-id "${appStoreConnectAppId}" \
          --bundle-version "${build}" \
          --bundle-short-version-string "${version}" \
          --bundle-id "${bundleId}" \
          --apiKey "${ascUploadConfig.keyId}" \
          --apiIssuer "${ascUploadConfig.issuerId}"`,
        {
          cwd: repoRoot,
          env: {
            API_PRIVATE_KEYS_DIR: ascUploadConfig.privateKeyDir,
          },
        }
      );
    } else {
      await runUploadCommand(
        `xcrun altool --upload-app \
          --type ios \
          --file "${ipaPath}" \
          --apiKey "${ascUploadConfig.keyId}" \
          --apiIssuer "${ascUploadConfig.issuerId}"`,
        {
          cwd: IOS_PROJECT_PATH,
          env: {
            API_PRIVATE_KEYS_DIR: ascUploadConfig.privateKeyDir,
          },
        }
      );
    }

    success('Upload complete! Build will appear in App Store Connect shortly.');
    return artifact;
  }

  if (process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID) {
    throw new Error('Pipeline iOS upload requires App Store Connect API key authentication');
  }

  // Fallback to Apple ID credentials for environments without an ASC API key file.
  if (!process.env.APPLE_ID || !process.env.APPLE_APP_SPECIFIC_PASSWORD) {
    error('Missing App Store Connect upload credentials in environment:');
    error('Preferred: ASC_ISSUER_ID, ASC_KEY_ID, and ASC_KEY_PATH');
    error('Fallback: APPLE_ID and APPLE_APP_SPECIFIC_PASSWORD');
    process.exit(1);
  }
  const appleId = process.env.APPLE_ID;
  const appPassword = process.env.APPLE_APP_SPECIFIC_PASSWORD;

  // Use xcrun altool (Xcode command line tool) to upload
  await authorizePipelineRelease();
  await runUploadCommand(
    `xcrun altool --upload-app \
      --type ios \
      --file "${ipaPath}" \
      --username "${appleId}" \
      --password "${appPassword}"`,
    { cwd: IOS_PROJECT_PATH, sanitize: true }
  );

  success('Upload complete! Build will appear in App Store Connect shortly.');
  return artifact;
}

function securityScanReleaseArtifact(ipaPath) {
  log('Running release security scan (IPA)...');
  const findings = scanReleaseZip(ipaPath);
  if (findings.length > 0) {
    error('Release security scan failed: potential credential leak detected');
    for (const f of findings) {
      error(`- ${f.type}:${f.name} in ${f.file}`);
    }
    process.exit(1);
  }
  success('Release security scan passed');
}

function base64UrlEncode(value) {
  return Buffer.from(value)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function readAscPrivateKey(keyPathRaw) {
  if (process.env.APP_STORE_CONNECT_PRIVATE_KEY || process.env.ASC_PRIVATE_KEY) {
    return (process.env.APP_STORE_CONNECT_PRIVATE_KEY || process.env.ASC_PRIVATE_KEY).replace(
      /\\n/g,
      '\n'
    );
  }

  const keyPath = path.isAbsolute(keyPathRaw)
    ? keyPathRaw
    : path.resolve(operatorRoots.operatorPackageRoot, keyPathRaw);
  if (!fs.existsSync(keyPath)) {
    throw new Error(`App Store Connect API key not found at ${keyPath}`);
  }
  return readOperatorFile(keyPath,{bound:operatorRoots.bound,optional:false}).toString('utf8').trim();
}

function storedAscCredential(native = false) {
  const env = process.env;
  if (env.APP_STORE_CONNECT_KEY_ID || env.ASC_KEY_ID || env.APP_STORE_CONNECT_API_KEY_ID ||
      env.APP_STORE_CONNECT_ISSUER_ID || env.ASC_ISSUER_ID || env.APP_STORE_CONNECT_API_ISSUER_ID ||
      env.APP_STORE_CONNECT_KEY_PATH || env.ASC_KEY_PATH || env.APP_STORE_CONNECT_API_KEY_PATH ||
      env.APP_STORE_CONNECT_PRIVATE_KEY_PATH || env.APP_STORE_CONNECT_PRIVATE_KEY || env.ASC_PRIVATE_KEY) return null;
  return require('../../../scripts/deploy/app-store-connect-credential.cjs')
    .storedAppStoreCredential(env.ASC_APP_ID || env.APP_STORE_CONNECT_APP_ID, {native});
}

function buildXcodeAuthenticationArgs() {
  const shouldUseAscAuthForXcodebuild =
    process.env.AGLIT_IOS_USE_ASC_XCODEBUILD_AUTH === '1' ||
    process.env.AGLIT_IOS_USE_ASC_XCODEBUILD_AUTH === 'true';

  if (!shouldUseAscAuthForXcodebuild) {
    log('Using locally signed-in Xcode Apple account for archive/export authentication.');
    return '';
  }

  const keyId = (
    process.env.APP_STORE_CONNECT_KEY_ID ||
    process.env.ASC_KEY_ID ||
    process.env.APP_STORE_CONNECT_API_KEY_ID
  )
    ?.trim()
    .replace(/^"+|"+$/g, '');
  const issuerId = (
    process.env.APP_STORE_CONNECT_ISSUER_ID ||
    process.env.ASC_ISSUER_ID ||
    process.env.APP_STORE_CONNECT_API_ISSUER_ID
  )
    ?.trim()
    .replace(/^"+|"+$/g, '');
  const keyPathRaw = (
    process.env.APP_STORE_CONNECT_KEY_PATH ||
    process.env.ASC_KEY_PATH ||
    process.env.APP_STORE_CONNECT_API_KEY_PATH
  )
    ?.trim()
    .replace(/^"+|"+$/g, '');

  if (!keyId || !issuerId || !keyPathRaw) {
    const stored = storedAscCredential(true);
    if (stored) return `-authenticationKeyPath ${quoteShellArg(stored.keyPath)} -authenticationKeyID "${stored.keyId}" -authenticationKeyIssuerID "${stored.issuerId}"`;
    return '';
  }

  const keyPath = path.isAbsolute(keyPathRaw)
    ? keyPathRaw
    : path.resolve(operatorRoots.operatorPackageRoot, keyPathRaw);

  if (!fs.existsSync(keyPath)) {
    log(`App Store Connect key path for xcodebuild auth not found, skipping: ${keyPath}`);
    return '';
  }

  if(operatorRoots.bound)readOperatorFile(keyPath,{bound:true,optional:false});
  return `-authenticationKeyPath "${keyPath}" -authenticationKeyID "${keyId}" -authenticationKeyIssuerID "${issuerId}"`;
}

function resolveAppStoreConnectApiConfig() {
  const issuerId = process.env.APP_STORE_CONNECT_ISSUER_ID || process.env.ASC_ISSUER_ID;
  const keyId = process.env.APP_STORE_CONNECT_KEY_ID || process.env.ASC_KEY_ID;
  const keyPathRaw =
    process.env.APP_STORE_CONNECT_KEY_PATH ||
    process.env.APP_STORE_CONNECT_PRIVATE_KEY_PATH ||
    process.env.ASC_KEY_PATH;
  const appId = process.env.ASC_APP_ID || process.env.APP_STORE_CONNECT_APP_ID;

  const stored = storedAscCredential();
  if (stored && appId) return {appId, ...stored};

  if (
    !issuerId ||
    !keyId ||
    (!keyPathRaw && !process.env.APP_STORE_CONNECT_PRIVATE_KEY && !process.env.ASC_PRIVATE_KEY)
  ) {
    throw new Error(
      [
        'Missing App Store Connect API credentials.',
        'Set ASC_ISSUER_ID, ASC_KEY_ID, and ASC_KEY_PATH (or ASC_PRIVATE_KEY).',
      ].join(' ')
    );
  }

  if (!appId) {
    throw new Error('ASC_APP_ID is required for App Store review submission.');
  }

  return {
    appId,
    issuerId,
    keyId,
    privateKey: readAscPrivateKey(keyPathRaw),
  };
}

function resolveAppStoreConnectUploadConfig() {
  const issuerId = process.env.APP_STORE_CONNECT_ISSUER_ID || process.env.ASC_ISSUER_ID;
  const keyId = process.env.APP_STORE_CONNECT_KEY_ID || process.env.ASC_KEY_ID;
  const keyPathRaw =
    process.env.APP_STORE_CONNECT_KEY_PATH ||
    process.env.APP_STORE_CONNECT_PRIVATE_KEY_PATH ||
    process.env.ASC_KEY_PATH;

  if (!issuerId || !keyId || !keyPathRaw) {
    const stored = storedAscCredential(true);
    if (stored) return {issuerId: stored.issuerId, keyId: stored.keyId, privateKeyDir: path.dirname(stored.keyPath)};
    return null;
  }

  const keyPath = path.isAbsolute(keyPathRaw)
    ? keyPathRaw
    : path.resolve(operatorRoots.operatorPackageRoot, keyPathRaw);
  if (!fs.existsSync(keyPath)) {
    throw new Error(`App Store Connect API key not found at ${keyPath}`);
  }

  if(operatorRoots.bound)readOperatorFile(keyPath,{bound:true,optional:false});
  const expectedName = `AuthKey_${keyId}.p8`;
  if (path.basename(keyPath) !== expectedName) {
    throw new Error(
      `ASC_KEY_PATH must point to ${expectedName} for altool API-key upload auth. Current path: ${keyPath}`
    );
  }

  return {
    issuerId,
    keyId,
    privateKeyDir: path.dirname(keyPath),
  };
}

function createAppStoreConnectJwt(config) {
  // Allow for clock skew on the first request. Keep the same 20-minute
  // lifetime from issuance, including the skew allowance.
  const issuedAt = Math.floor(Date.now() / 1000) - 30;
  const header = { alg: 'ES256', kid: config.keyId, typ: 'JWT' };
  const payload = {
    iss: config.issuerId,
    exp: issuedAt + 20 * 60,
    aud: 'appstoreconnect-v1',
    iat: issuedAt,
  };
  const unsigned = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(
    JSON.stringify(payload)
  )}`;
  const signer = crypto.createSign('SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign({ key: config.privateKey, dsaEncoding: 'ieee-p1363' });
  return `${unsigned}.${base64UrlEncode(signature)}`;
}

function appendQuery(url, params) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      query.set(key, String(value));
    }
  }
  const queryString = query.toString();
  return queryString ? `${url}?${queryString}` : url;
}

async function ascRequest(token, pathOrUrl, options = {}) {
  const readOnly = ['GET', 'HEAD'].includes(String(options.method || 'GET').toUpperCase());
  if (!readOnly) {
    await authorizePipelineRelease();
  }
  const url = pathOrUrl.startsWith('https://') ? pathOrUrl : `${ASC_BASE_URL}${pathOrUrl}`;
  let response;
  for (let attempt = 0; ; attempt++) {
    try {
      response = await fetch(url, {
        ...options,
        ...(readOnly && !options.signal ? { signal: AbortSignal.timeout(20000) } : {}),
        headers: {
          Authorization: `Bearer ${token}`,
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          ...(options.headers || {}),
        },
      });
      break;
    } catch (error) {
      if (!readOnly || options.signal?.aborted || attempt >= 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }

  const contentType = (response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
  const text = await response.text();
  let payload = text;
  if ((contentType === 'application/json' || /^application\/[a-z0-9!#$&^_.+-]+\+json$/.test(contentType)) && text.trim()) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  } else if (!text.trim()) {
    payload = null;
  }

  if (!response.ok) {
    const err = new Error(
      `ASC API request failed (${response.status}) for ${url}: ${JSON.stringify(payload)}`
    );
    err.status = response.status;
    err.payload = payload;
    err.url = url;
    throw err;
  }

  return payload;
}

async function ensureImportedArchiveNfcCapability() {
  await authorizePipelineRelease();
  const config = resolveAppStoreConnectApiConfig();
  if (String(config.appId) !== '6754395814') throw new Error('Unexpected mobile signing application');
  const token = createAppStoreConnectJwt(config);
  const bundles = await ascRequest(token,'/bundleIds?filter[identifier]=ai.aglit.mobile');
  const exact = (bundles.data || []).filter(item=>item.attributes?.identifier==='ai.aglit.mobile');
  if (exact.length !== 1 || !/^[A-Za-z0-9-]+$/.test(exact[0].id)) throw new Error('Exact mobile bundle identity required for NFC provisioning');
  const id = exact[0].id;
  const current = await ascRequest(token,`/bundleIds/${id}/bundleIdCapabilities`);
  if (!(current.data || []).some(item=>item.attributes?.capabilityType==='NFC_TAG_READING')) {
    await ascRequest(token,'/bundleIdCapabilities',{method:'POST',body:JSON.stringify({data:{type:'bundleIdCapabilities',attributes:{capabilityType:'NFC_TAG_READING'},relationships:{bundleId:{data:{type:'bundleIds',id}}}}})});
  }
  const observed = await ascRequest(token,`/bundleIds/${id}/bundleIdCapabilities`);
  if (!(observed.data || []).some(item=>item.attributes?.capabilityType==='NFC_TAG_READING')) throw new Error('NFC provisioning capability was not confirmed');
  log('Existing mobile App ID NFC capability verified; signing keys remain local.');
}

async function ensureImportedArchiveDistributionProfiles() {
  await authorizePipelineRelease();
  const config = resolveAppStoreConnectApiConfig();
  const token = createAppStoreConnectJwt(config);
  const identities = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning', resolveDefaultKeychainPath()], {encoding:'utf8'});
  if (identities.status !== 0) throw new Error('Local distribution identity is unavailable');
  const fingerprints = [...identities.stdout.matchAll(/([A-F0-9]{40}) "Apple Distribution: [^"]+ \(JXF6MR68Q8\)"/g)].map(m=>m[1].toLowerCase());
  const pinnedCertificate = (process.env.AGLIT_IOS_DISTRIBUTION_CERTIFICATE_SHA1 || '').trim().toLowerCase();
  if (pinnedCertificate && (!/^[a-f0-9]{40}$/.test(pinnedCertificate) || !fingerprints.includes(pinnedCertificate))) {
    throw new Error('Requested distribution certificate is not an installed signing identity');
  }
  const certificates = await ascRequest(token, '/certificates?limit=200');
  if (certificates.links?.next) throw new Error('Incomplete distribution certificate readback');
  const matches = (certificates.data || []).filter(c=>['DISTRIBUTION','IOS_DISTRIBUTION'].includes(c.attributes?.certificateType) && Date.parse(c.attributes.expirationDate)>Date.now() && fingerprints.includes(crypto.createHash('sha1').update(Buffer.from(c.attributes.certificateContent,'base64')).digest('hex')) && (!pinnedCertificate || crypto.createHash('sha1').update(Buffer.from(c.attributes.certificateContent,'base64')).digest('hex') === pinnedCertificate));
  if (matches.length !== 1) throw new Error('One existing local distribution certificate is required');
  const certificate = matches[0];
  const bundles = await ascRequest(token, '/bundleIds?filter[identifier]=ai.aglit.mobile&limit=200');
  const existing = await ascRequest(token, '/profiles?filter[profileType]=IOS_APP_STORE&limit=200');
  if (bundles.links?.next || existing.links?.next) throw new Error('Incomplete provisioning readback');
  const directory = path.join(os.homedir(),'Library/MobileDevice/Provisioning Profiles');
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  for (const bundleId of Object.values(resolveIosBundleIds('ai.aglit.mobile'))) {
    const exact = (bundles.data || []).filter(b=>b.attributes?.identifier===bundleId);
    if (exact.length !== 1) throw new Error('Exact provisioning bundle is required');
    const targetName = { 'ai.aglit.mobile':'AglitAI', 'ai.aglit.mobile.NotificationServiceV2':'NotificationService', 'ai.aglit.mobile.VoiceLiveActivityV2':'VoiceLiveActivity' }[bundleId];
    const sourceEntitlements = fs.readFileSync(path.join(IOS_PROJECT_PATH,targetName,targetName+'.entitlements'));
    const entitlementHash = crypto.createHash('sha256').update(sourceEntitlements).digest('hex').slice(0,12);
    const name = 'Aglit retained ' + getCurrentBuildNumber() + ' ' + certificate.id + ' ' + bundleId + ' ' + entitlementHash;
    const prior = (existing.data || []).filter(p=>p.attributes?.name===name);
    if (prior.length>1 || prior.some(p=>p.attributes.profileState!=='ACTIVE')) throw new Error('Retained profile requires inspection');
    await authorizePipelineRelease();
    const profile = prior[0] || (await ascRequest(token,'/profiles',{method:'POST',body:JSON.stringify({data:{type:'profiles',attributes:{name,profileType:'IOS_APP_STORE'},relationships:{bundleId:{data:{type:'bundleIds',id:exact[0].id}},certificates:{data:[{type:'certificates',id:certificate.id}]}}}})})).data;
    const certs = await ascRequest(token,`/profiles/${profile.id}/certificates`);
    const bound = await ascRequest(token,`/profiles/${profile.id}/bundleId`);
    if (certs.data?.length!==1 || certs.data[0].id!==certificate.id || bound.data?.id!==exact[0].id || !/^[a-f0-9-]{36}$/i.test(profile.attributes?.uuid)) throw new Error('Retained profile identity readback failed');
    const bytes = Buffer.from(profile.attributes.profileContent || '', 'base64');
    if (!bytes.length) throw new Error('Retained profile content missing');
    const file = path.join(directory,`${profile.attributes.uuid}.mobileprovision`);
    if (fs.existsSync(file)) {
      if (!fs.readFileSync(file).equals(bytes)) throw new Error('Installed profile differs from Apple receipt');
    } else fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});
    const xml = decodeProvisioningProfile(file);
    if (!xml || !isDistributionProvisioningProfile(xml) || readProvisioningProfileValue(xml,'application-identifier')!==`JXF6MR68Q8.${bundleId}`) throw new Error('Downloaded profile validation failed');
    if (bundleId==='ai.aglit.mobile' && (!/<key>aps-environment<\/key>\s*<string>production<\/string>/.test(xml) || !profileHasNfcTagReading(xml))) throw new Error('Downloaded app profile lacks production push or NFC');
    if (bundleId==='ai.aglit.mobile' && sourceEntitlements.includes('<key>com.apple.developer.usernotifications.communication</key>') && !profileHasCommunicationNotifications(xml)) throw new Error('Downloaded app profile lacks requested communication notifications');
  }
  log('Exact App Store profiles verified against the existing local distribution identity.');
}

async function listIosAppStoreVersions(token, appId) {
  const response = await ascRequest(
    token,
    appendQuery(`/apps/${appId}/appStoreVersions`, {
      'filter[platform]': 'IOS',
      'fields[appStoreVersions]': 'versionString,appStoreState,platform',
      limit: 200,
    })
  );
  return Array.isArray(response?.data) ? response.data : [];
}

function findIosAppStoreVersion(versions, versionString) {
  return versions.find(
    entry =>
      entry?.attributes?.versionString === versionString && entry?.attributes?.platform === 'IOS'
  );
}

async function appStoreVersionHasUploadedBuild(token, versionId) {
  const relationship = await ascRequest(
    token,
    `/appStoreVersions/${versionId}/relationships/build`
  );
  return Boolean(relationship?.data?.id);
}

async function deleteSupersededEditableAppStoreVersions(
  token,
  appId,
  targetVersionString,
  { dryRun = false } = {}
) {
  const versions = await listIosAppStoreVersions(token, appId);
  const candidates = versions.filter(entry => {
    const attributes = entry?.attributes || {};
    return (
      entry?.id &&
      attributes.platform === 'IOS' &&
      attributes.versionString !== targetVersionString &&
      EDITABLE_APP_STORE_VERSION_STATES.has(attributes.appStoreState)
    );
  });

  const described = await Promise.all(
    candidates.map(async version => ({
      version,
      hasUploadedBuild: await appStoreVersionHasUploadedBuild(token, version.id),
    }))
  );
  const preservedVersions = described
    .filter(entry => entry.hasUploadedBuild)
    .map(entry => entry.version);
  const superseded = described.filter(entry => !entry.hasUploadedBuild).map(entry => entry.version);

  for (const version of preservedVersions) {
    log(
      `Preserving App Store version ${version.attributes?.versionString || 'unknown'}; App Store Connect does not allow deleting a version after a build has been uploaded.`
    );
  }

  if (!superseded.length) {
    log(`No superseded editable App Store versions found for target ${targetVersionString}.`);
    return { deleted: [], preservedVersions, versions };
  }

  for (const version of superseded) {
    const versionString = version.attributes?.versionString || 'unknown';
    const state = version.attributes?.appStoreState || 'unknown';
    if (dryRun) {
      log(`Would delete superseded App Store version ${versionString} (state=${state}).`);
      continue;
    }
    log(`Deleting superseded App Store version ${versionString} (state=${state})...`);
    try {
      await ascRequest(token, `/appStoreVersions/${version.id}`, { method: 'DELETE' });
    } catch (err) {
      if (err?.status === 404) {
        log(`Superseded App Store version ${versionString} was already removed.`);
        continue;
      }
      if (err?.status === 409) {
        const latest = findIosAppStoreVersion(
          await listIosAppStoreVersions(token, appId),
          versionString
        );
        const latestState = latest?.attributes?.appStoreState;
        if (!latest || !EDITABLE_APP_STORE_VERSION_STATES.has(latestState)) {
          log(
            `Preserving App Store version ${versionString}; its state changed to ${latestState || 'removed'} during cleanup.`
          );
          continue;
        }
      }
      throw err;
    }
  }

  if (!dryRun) {
    success(`Deleted ${superseded.length} superseded editable App Store version(s)`);
  }
  return { deleted: superseded, preservedVersions, versions };
}

async function findOrCreateAppStoreVersion(token, appId, versionString, {preserveExisting=false}={}) {
  const queryUrl = appendQuery(`/apps/${appId}/appStoreVersions`, {
    'filter[platform]': 'IOS',
    'filter[versionString]': versionString,
    'fields[appStoreVersions]': 'versionString,appStoreState,platform',
    limit: 10,
  });
  const versions = await ascRequest(token, queryUrl);
  const existing = (versions.data || []).find(
    entry =>
      entry?.attributes?.versionString === versionString && entry?.attributes?.platform === 'IOS'
  );
  if (existing) {
    if(preserveExisting)throw new Error('App Store release slot changed; preserve its existing version');
    log(
      `Using App Store version ${versionString} (${existing.id}, state=${existing.attributes?.appStoreState || 'unknown'})`
    );
    return existing;
  }

  log(`Creating App Store version ${versionString}...`);
  try {
    const created = await ascRequest(token, '/appStoreVersions', {
      method: 'POST',
      body: JSON.stringify({
        data: {
          type: 'appStoreVersions',
          attributes: {
            platform: 'IOS',
            versionString,
          },
          relationships: {
            app: {
              data: { type: 'apps', id: appId },
            },
          },
        },
      }),
    });
    success(`Created App Store version ${versionString}`);
    return created.data;
  } catch (err) {
    if(preserveExisting)throw err;
    const currentVersionConflict =
      err?.status === 409 &&
      JSON.stringify(err.payload || err.message || '').includes(
        'You cannot create a new version of the App in the current state'
      );
    if (!currentVersionConflict) {
      throw err;
    }

    const versionsAfterConflict = await listIosAppStoreVersions(token, appId);
    const racedTarget = findIosAppStoreVersion(versionsAfterConflict, versionString);
    if (racedTarget) {
      log(`App Store version ${versionString} was created by another retry; reusing it.`);
      return racedTarget;
    }
    const editable = versionsAfterConflict.filter(
      entry =>
        entry?.id &&
        entry?.attributes?.platform === 'IOS' &&
        EDITABLE_APP_STORE_VERSION_STATES.has(entry.attributes.appStoreState)
    );
    if (editable.length !== 1) throw err;
    const current = editable[0];
    if (
      versionString.localeCompare(current.attributes.versionString, undefined, { numeric: true }) <=
      0
    ) {
      throw err;
    }
    // ASC keeps a rejected version with an uploaded build as the platform's
    // editable release slot. Advance that slot instead of creating a second one.
    log(
      `Updating editable App Store version ${current.attributes.versionString} to ${versionString}...`
    );
    const updated = await ascRequest(token, `/appStoreVersions/${current.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        data: { type: 'appStoreVersions', id: current.id, attributes: { versionString } },
      }),
    });
    return updated.data;
  }
}

async function listCandidateBuilds(token, appId, versionString, buildNumber) {
  const buildNumberString = buildNumber == null ? null : String(buildNumber);
  const buildsUrl = appendQuery('/builds', {
    'filter[app]': appId,
    'filter[preReleaseVersion.platform]': 'IOS',
    'filter[version]': buildNumberString,
    'filter[preReleaseVersion.version]': versionString,
    sort: '-uploadedDate',
    'fields[builds]': 'version,processingState,uploadedDate',
    limit: 200,
  });
  const builds = await ascRequest(token, buildsUrl);
  return (builds.data || []).filter(build => {
    const attrs = build.attributes || {};
    return !buildNumberString || String(attrs.version) === buildNumberString;
  });
}

const processingWaits=new Map();
function waitForProcessedBuild(tokenProvider,appId,versionString,buildNumber){
  const key=JSON.stringify([appId,versionString,buildNumber]);
  if(!processingWaits.has(key))processingWaits.set(key,(async()=>{
    const finish=startStage('mobile-ios','apple-processing');
    try{const build=await waitForProcessedBuildUncached(tokenProvider,appId,versionString,buildNumber);finish('succeeded');return build;}catch(error){finish('failed');throw error;}
  })());
  return processingWaits.get(key);
}
async function waitForProcessedBuildUncached(tokenProvider, appId, versionString, buildNumber) {
  const timeoutMs = process.env.IOS_REVIEW_SUBMIT_WAIT_MS
    ? Number(process.env.IOS_REVIEW_SUBMIT_WAIT_MS)
    : 45 * 60 * 1000;
  const pollMs = process.env.IOS_REVIEW_SUBMIT_POLL_MS
    ? Number(process.env.IOS_REVIEW_SUBMIT_POLL_MS)
    : 60 * 1000;
  const deadline = Date.now() + (Number.isFinite(timeoutMs) ? timeoutMs : 45 * 60 * 1000);
  const interval = Number.isFinite(pollMs) ? pollMs : 60 * 1000;

  while (Date.now() < deadline) {
    const token = typeof tokenProvider === 'function' ? tokenProvider() : tokenProvider;
    const builds = await listCandidateBuilds(token, appId, versionString, buildNumber);
    const validBuild = builds.find(build => build.attributes?.processingState === 'VALID');
    if (validBuild) {
      success(
        `Found processed iOS build ${versionString} (${validBuild.attributes?.version || 'unknown'})`
      );
      return validBuild;
    }

    const latestState = builds[0]?.attributes?.processingState || 'not found yet';
    log(`Waiting for App Store build processing (${latestState})...`);
    await new Promise(resolve => setTimeout(resolve, interval));
  }

  throw new Error(
    `Timed out waiting for App Store Connect build ${versionString}${
      buildNumber ? ` (${buildNumber})` : ''
    } to finish processing.`
  );
}

function resolveUsesNonExemptEncryption() {
  return ['1', 'true', 'yes'].includes(
    (process.env.IOS_USES_NON_EXEMPT_ENCRYPTION || '').trim().toLowerCase()
  );
}

async function updateBuildExportCompliance(token, buildId) {
  const usesNonExemptEncryption = resolveUsesNonExemptEncryption();
  log(
    `Setting build export compliance: usesNonExemptEncryption=${usesNonExemptEncryption ? 'true' : 'false'}`
  );
  try {
    await ascRequest(token, `/builds/${buildId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        data: {
          type: 'builds',
          id: buildId,
          attributes: {
            usesNonExemptEncryption,
          },
        },
      }),
    });
  } catch (err) {
    const alreadySet =
      err?.status === 409 &&
      JSON.stringify(err.payload || err.message || '').includes('already set');
    if (!alreadySet) {
      throw err;
    }
    log('Build export compliance already set.');
    return;
  }
  success('Build export compliance updated');
}

async function listReviewSubmissions(token, appId, states) {
  const submissions = [];
  for (const state of states) {
    const response = await ascRequest(
      token,
      appendQuery('/reviewSubmissions', {
        'filter[app]': appId,
        'filter[platform]': 'IOS',
        'filter[state]': state,
        'fields[reviewSubmissions]': 'platform,submittedDate,state',
        limit: 200,
      })
    );
    submissions.push(...(Array.isArray(response?.data) ? response.data : []));
  }
  return submissions;
}

async function readReviewSubmissionVersions(token, submissionId) {
  const response = await ascRequest(
    token,
    appendQuery(`/reviewSubmissions/${submissionId}/items`, {
      include: 'appStoreVersion',
      'fields[reviewSubmissionItems]': 'appStoreVersion',
      'fields[appStoreVersions]': 'versionString,appStoreState,platform',
      limit: 200,
    })
  );
  const included = Array.isArray(response?.included) ? response.included : [];
  return included.filter(entry => entry?.type === 'appStoreVersions');
}

async function waitForReviewSubmissionCancellation(token, appId) {
  const timeoutMs = process.env.IOS_CANCEL_REVIEW_WAIT_MS
    ? Number(process.env.IOS_CANCEL_REVIEW_WAIT_MS)
    : 120 * 1000;
  const pollMs = process.env.IOS_CANCEL_REVIEW_POLL_MS
    ? Number(process.env.IOS_CANCEL_REVIEW_POLL_MS)
    : 5 * 1000;
  const deadline = Date.now() + (Number.isFinite(timeoutMs) ? timeoutMs : 120 * 1000);
  const interval = Number.isFinite(pollMs) ? pollMs : 5 * 1000;

  while (Date.now() < deadline) {
    const canceling = await listReviewSubmissions(token, appId, ['CANCELING']);
    if (!canceling.length) {
      return;
    }
    log(`Waiting for ${canceling.length} App Store review submission cancellation(s)...`);
    await new Promise(resolve => setTimeout(resolve, interval));
  }

  throw new Error('Previous App Store review cancellation is unresolved; preserve the replacement build and retry after reconciliation.');
}

async function cancelSupersededReviewSubmissions(
  token,
  appId,
  targetVersionString,
  { dryRun = false } = {}
) {
  const submissions = await listReviewSubmissions(token, appId, PENDING_REVIEW_SUBMISSION_STATES);
  if (!submissions.length) {
    log('No pending App Store review submissions found.');
    return { canceled: [], targetSubmission: null, preservedEmpty: [], preserved: [] };
  }

  const described = [];
  for (const submission of submissions) {
    const versions = await readReviewSubmissionVersions(token, submission.id);
    described.push({ submission, versions });
  }

  const target = described.find(({ versions }) =>
    versions.some(version => version?.attributes?.versionString === targetVersionString)
  );
  const superseded = described.filter(({ submission, versions }) => {
    if (versions.some(version => version?.attributes?.versionString === targetVersionString)) {
      return false;
    }
    return versions.length > 0;
  });
  const preservedEmpty = described.filter(
    ({ submission, versions }) =>
      versions.length === 0 && submission?.attributes?.state === 'READY_FOR_REVIEW'
  );
  const preserved = described.filter(
    entry => !superseded.includes(entry) && !preservedEmpty.includes(entry) && entry !== target
  );

  for (const { submission, versions } of superseded) {
    const state = submission.attributes?.state || 'unknown';
    const versionNames = versions
      .map(version => version?.attributes?.versionString)
      .filter(Boolean)
      .join(', ');
    if (dryRun) {
      log(
        `Would cancel superseded App Store review submission (state=${state}, versions=${versionNames || 'none'}).`
      );
      continue;
    }
    log(
      `Canceling superseded App Store review submission (state=${state}, versions=${versionNames || 'none'})...`
    );
    try {
      await ascRequest(token, `/reviewSubmissions/${submission.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          data: {
            type: 'reviewSubmissions',
            id: submission.id,
            attributes: {
              canceled: true,
            },
          },
        }),
      });
    } catch (err) {
      if (err?.status === 404 || err?.status === 409) {
        log('Review submission changed while cleanup was running; treating it as reconciled.');
        continue;
      }
      throw err;
    }
  }

  if (!dryRun && superseded.length) {
    await waitForReviewSubmissionCancellation(token, appId);
    success(`Canceled ${superseded.length} superseded App Store review submission(s)`);
  }
  if (target) {
    const state = target.submission.attributes?.state || 'unknown';
    log(
      `Preserving target App Store review submission for ${targetVersionString} (state=${state}).`
    );
  }
  for (const { submission } of preservedEmpty) {
    log(
      `Preserving empty App Store review submission shell (state=${submission.attributes?.state || 'unknown'}); it contains no release version to cancel.`
    );
  }
  for (const { submission } of preserved) {
    log(
      `Preserving unclassified pending review submission (state=${submission.attributes?.state || 'unknown'}).`
    );
  }
  return {
    canceled: superseded.map(entry => entry.submission),
    targetSubmission: target?.submission || null,
    preservedEmpty: preservedEmpty.map(entry => entry.submission),
    preserved: preserved.map(entry => entry.submission),
  };
}

async function reconcilePendingAppStoreReleases(params) {
  const { token, appId, targetVersionString, dryRun = false } = params;
  const reviewResult = await cancelSupersededReviewSubmissions(token, appId, targetVersionString, {
    dryRun,
  });
  const versionResult = await deleteSupersededEditableAppStoreVersions(
    token,
    appId,
    targetVersionString,
    { dryRun }
  );
  const currentVersions = dryRun
    ? versionResult.versions
    : await listIosAppStoreVersions(token, appId);
  const targetVersion = findIosAppStoreVersion(currentVersions, targetVersionString) || null;
  return { ...reviewResult, ...versionResult, targetVersion, versions: currentVersions };
}

async function attachBuildToVersion(token, versionId, buildId) {
  log('Attaching processed build to App Store version...');
  await ascRequest(token, `/appStoreVersions/${versionId}/relationships/build`, {
    method: 'PATCH',
    body: JSON.stringify({
      data: {
        type: 'builds',
        id: buildId,
      },
    }),
  });
  success('Build attached to App Store version');
}

function resolveIosWhatsNew() {
  if (process.env.IOS_WHATS_NEW) {
    return process.env.IOS_WHATS_NEW.trim();
  }
  if (process.env.IOS_WHATS_NEW_FILE && fs.existsSync(process.env.IOS_WHATS_NEW_FILE)) {
    return fs.readFileSync(process.env.IOS_WHATS_NEW_FILE, 'utf8').trim();
  }
  return 'Bug fixes and performance improvements.';
}

async function updateAppStoreReleaseNotes(token, versionId) {
  const whatsNew = resolveIosWhatsNew();
  if (!process.env.IOS_WHATS_NEW && !process.env.IOS_WHATS_NEW_FILE) {
    log('No IOS_WHATS_NEW or IOS_WHATS_NEW_FILE set; using default App Store release notes.');
  }

  const localizations = await ascRequest(
    token,
    appendQuery(`/appStoreVersions/${versionId}/appStoreVersionLocalizations`, {
      'fields[appStoreVersionLocalizations]': 'locale,whatsNew',
      limit: 200,
    })
  );
  const entries = Array.isArray(localizations.data) ? localizations.data : [];
  if (!entries.length) {
    log('No App Store version localizations returned; skipping release notes update.');
    return;
  }

  for (const localization of entries) {
    await ascRequest(token, `/appStoreVersionLocalizations/${localization.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        data: {
          type: 'appStoreVersionLocalizations',
          id: localization.id,
          attributes: {
            whatsNew,
          },
        },
      }),
    });
  }
  success(`Updated release notes for ${entries.length} App Store localization(s)`);
}

function getArgValue(args, name) {
  const inline = args.find(arg => arg.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  const index = args.indexOf(name);
  return index !== -1 ? args[index + 1] : null;
}

function parseCsv(value) {
  if (!value) return [];
  return String(value)
    .split(',')
    .map(entry => entry.trim())
    .filter(Boolean);
}

function parseTestFlightGroupSelectors(args) {
  return parseCsv(
    getArgValue(args, '--testflight-groups') ||
      process.env.IOS_TESTFLIGHT_GROUPS ||
      process.env.TESTFLIGHT_GROUPS ||
      ''
  );
}

async function listBetaGroups(token, appId) {
  const groups = await ascRequest(
    token,
    appendQuery(`/apps/${appId}/betaGroups`, {
      'fields[betaGroups]': 'name,isInternalGroup,publicLinkEnabled,publicLink,createdDate',
      limit: 200,
    })
  );
  return Array.isArray(groups.data) ? groups.data : [];
}

function formatBetaGroup(group) {
  const attrs = group.attributes || {};
  const kind = attrs.isInternalGroup ? 'internal' : 'external';
  return `${attrs.name || group.id} (${kind}, id=${group.id})`;
}

async function resolveBetaGroups(token, appId, selectors) {
  const groups = await listBetaGroups(token, appId);
  if (!groups.length) {
    throw new Error('No TestFlight beta groups returned for this app.');
  }

  if (selectors.includes('all') || selectors.includes('*')) {
    return groups;
  }

  if (!selectors.length) {
    if (groups.length === 1) {
      log(
        `No IOS_TESTFLIGHT_GROUPS set; using the only TestFlight group: ${formatBetaGroup(groups[0])}`
      );
      return groups;
    }
    throw new Error(
      [
        'Multiple TestFlight groups exist. Set IOS_TESTFLIGHT_GROUPS or pass --testflight-groups.',
        `Available groups: ${groups.map(formatBetaGroup).join(', ')}`,
      ].join(' ')
    );
  }

  const normalized = selector => selector.trim().toLowerCase();
  const selected = [];
  const missing = [];
  for (const selector of selectors) {
    const idMatch = groups.find(group => group.id === selector);
    const matches = idMatch
      ? [idMatch]
      : groups.filter(group => normalized(group.attributes?.name || '') === normalized(selector));
    if (matches.length) {
      for (const match of matches) {
        if (!selected.some(group => group.id === match.id)) {
          selected.push(match);
        }
      }
    } else {
      missing.push(selector);
    }
  }

  if (missing.length) {
    throw new Error(
      [
        `Unknown TestFlight group(s): ${missing.join(', ')}`,
        `Available groups: ${groups.map(formatBetaGroup).join(', ')}`,
      ].join(' ')
    );
  }

  return selected;
}

async function listBuildsSubmittedForBetaReview(token, appId) {
  const states = ['WAITING_FOR_REVIEW', 'IN_REVIEW'];
  const response = await ascRequest(
    token,
    appendQuery(`/apps/${appId}/builds`, {
      'fields[builds]': 'version,processingState,uploadedDate,expired',
      limit: 200,
    })
  );
  const builds = [];
  for (const build of Array.isArray(response?.data) ? response.data : []) {
    if (build.attributes?.expired === true) {
      continue;
    }
    const submission = await readBetaReviewSubmissionForBuild(token, build.id);
    const state = submission?.attributes?.betaReviewState;
    if (state && states.includes(state)) {
      builds.push({
        ...build,
        betaReviewSubmission: submission,
      });
    }
  }
  return builds;
}

async function expireBuildsSubmittedForBetaReview(token, appId, excludeBuildId = null) {
  const builds = (await listBuildsSubmittedForBetaReview(token, appId)).filter(
    build => build.id !== excludeBuildId
  );
  if (!builds.length) {
    log('No pending TestFlight beta review builds to expire.');
    return [];
  }

  for (const build of builds) {
    const attrs = build.attributes || {};
    const state = build.betaReviewSubmission?.attributes?.betaReviewState || 'unknown';
    log(
      `Expiring TestFlight build ${attrs.version || build.id} (state=${state}) before new beta review...`
    );
    await ascRequest(token, `/builds/${build.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        data: {
          type: 'builds',
          id: build.id,
          attributes: {
            expired: true,
          },
        },
      }),
    });
  }

  success(`Expired ${builds.length} pending TestFlight beta review build(s)`);
  return builds;
}

async function addBuildToBetaGroups(token, buildId, groups) {
  if (!groups.length) {
    return;
  }
  log(`Adding build to TestFlight group(s): ${groups.map(formatBetaGroup).join(', ')}`);
  await ascRequest(token, `/builds/${buildId}/relationships/betaGroups`, {
    method: 'POST',
    body: JSON.stringify({
      data: groups.map(group => ({
        type: 'betaGroups',
        id: group.id,
      })),
    }),
  });
  success(`Build added to ${groups.length} TestFlight group(s)`);
}

function isExternallyAssignableStateError(err) {
  return (
    err?.status === 422 &&
    JSON.stringify(err.payload || err.message || '').includes('externally assignable')
  );
}

async function readBetaReviewSubmissionForBuild(token, buildId) {
  try {
    const submission = await ascRequest(
      token,
      appendQuery(`/builds/${buildId}/betaAppReviewSubmission`, {
        'fields[betaAppReviewSubmissions]': 'betaReviewState,submittedDate',
      })
    );
    return submission?.data || null;
  } catch (err) {
    if (err.status === 404) {
      return null;
    }
    throw err;
  }
}

async function submitBetaReviewForBuild(token, buildId) {
  const existing = await readBetaReviewSubmissionForBuild(token, buildId);
  if (existing) {
    const state = existing.attributes?.betaReviewState || 'unknown';
    success(`TestFlight beta review already exists (submission=${existing.id}, state=${state})`);
    return existing;
  }

  log('Submitting build for TestFlight beta review...');
  try {
    const submission = await ascRequest(token, '/betaAppReviewSubmissions', {
      method: 'POST',
      body: JSON.stringify({
        data: {
          type: 'betaAppReviewSubmissions',
          relationships: {
            build: {
              data: { type: 'builds', id: buildId },
            },
          },
        },
      }),
    });
    const state = submission?.data?.attributes?.betaReviewState || 'unknown';
    success(`Build submitted for TestFlight beta review (state=${state})`);
    return submission?.data || null;
  } catch (err) {
    if (err.status === 409) {
      const afterConflict = await readBetaReviewSubmissionForBuild(token, buildId);
      if (afterConflict) {
        const state = afterConflict.attributes?.betaReviewState || 'unknown';
        success(
          `TestFlight beta review already exists after conflict (submission=${afterConflict.id}, state=${state})`
        );
        return afterConflict;
      }
    }
    throw err;
  }
}

async function verifyInternalTestFlightAvailability(tokenProvider, buildId) {
  const deadline=Date.now()+600000;
  while(Date.now()<deadline){
    await authorizePipelineRelease();
    const observed=await ascRequest(tokenProvider(), `/builds/${buildId}/buildBetaDetail`);
    if(observed.data?.attributes?.internalBuildState==='IN_BETA_TESTING')return 'IN_BETA_TESTING';
    await new Promise(resolve=>setTimeout(resolve,15000));
  }
  throw new Error('Selected build is not available in internal TestFlight; no App Store review submitted');
}

async function verifyInternalTestFlightGroupMembership(tokenProvider, buildId, groups) {
  if (!groups.length) throw new Error('Actual internal TestFlight groups required');
  for (const group of groups) {
    if (group.attributes?.isInternalGroup !== true || typeof group.id !== 'string' || !/^[A-Za-z0-9-]{1,128}$/.test(group.id)) throw new Error('Actual internal TestFlight group required');
    const route = `/betaGroups/${encodeURIComponent(group.id)}/relationships/builds`;
    let next = `${ASC_BASE_URL}${appendQuery(route, {limit:200})}`, found = false;
    const seen = new Set();
    for (let page = 0; next && page < 10; page++) {
      const url = new URL(next, `${ASC_BASE_URL}/`);
      if (url.origin !== new URL(ASC_BASE_URL).origin || url.pathname !== `/v1${route}` || url.username || url.password || url.hash || seen.has(url.href)) throw new Error('Invalid TestFlight membership pagination');
      seen.add(url.href);
      const response = await ascRequest(tokenProvider(), url.href);
      if (!Array.isArray(response?.data)) throw new Error('Invalid TestFlight membership response');
      if (response.data.some(build => build.type === 'builds' && build.id === buildId)) { found = true; break; }
      next = response.links?.next || null;
    }
    if (!found) throw new Error('Exact processed build is not linked to every selected internal TestFlight group');
  }
}

async function submitBuildToTestFlight(params) {
  const { version, build, groupSelectors, submitBetaReview, internalOnly = false } = params;
  if (typeof globalThis.fetch !== 'function') {
    throw new Error('TestFlight automation requires Node.js with global fetch (Node 18+).');
  }

  const config = resolveAppStoreConnectApiConfig();
  const processedBuild = await waitForProcessedBuild(
    () => createAppStoreConnectJwt(config),
    config.appId,
    version,
    build
  );
  const token = createAppStoreConnectJwt(config);
  await updateBuildExportCompliance(token, processedBuild.id);
  const selected = await resolveBetaGroups(token, config.appId, internalOnly && !groupSelectors.length ? ['all'] : groupSelectors);
  const groups = internalOnly ? selected.filter(group => group.attributes?.isInternalGroup === true) : selected;
  if (internalOnly && !groups.length) throw new Error('No actual internal TestFlight group selected');
  const internalGroups = groups.filter(group => group.attributes?.isInternalGroup !== false);
  const externalGroups = groups.filter(group => group.attributes?.isInternalGroup === false);
  const hasExternalGroup = externalGroups.length > 0;
  if (hasExternalGroup && submitBetaReview) {
    await expireBuildsSubmittedForBetaReview(token, config.appId, processedBuild.id);
  }

  if (internalGroups.length) {
    log(
      `Internal TestFlight group(s) validated; App Store Connect does not assign builds directly to internal groups: ${internalGroups
        .map(formatBetaGroup)
        .join(', ')}`
    );
  }

  if (hasExternalGroup && submitBetaReview) {
    await submitBetaReviewForBuild(token, processedBuild.id);
    try {
      await addBuildToBetaGroups(token, processedBuild.id, externalGroups);
    } catch (err) {
      if (!isExternallyAssignableStateError(err)) {
        throw err;
      }
      log(
        `External TestFlight group assignment deferred by App Store Connect until beta review is assignable: ${externalGroups
          .map(formatBetaGroup)
          .join(', ')}`
      );
    }
  } else if (hasExternalGroup) {
    log('Skipping TestFlight beta review because --no-submit-beta-review was provided.');
    await addBuildToBetaGroups(token, processedBuild.id, externalGroups);
  } else {
    log('Selected TestFlight groups are internal; beta review is not required.');
  }

  const authorization=await authorizePipelineRelease();
  const internalBuildState=internalOnly||authorization?.submitForReview===true?await verifyInternalTestFlightAvailability(()=>createAppStoreConnectJwt(config),processedBuild.id):undefined;
  if (internalOnly) {
    await verifyInternalTestFlightGroupMembership(() => createAppStoreConnectJwt(config), processedBuild.id, groups);
  }
  return {
    buildId: processedBuild.id,
    ...(internalBuildState?{internalBuildState}:{}),
    groups: groups.map(group => ({
      id: group.id,
      name: group.attributes?.name || group.id,
      isInternalGroup: Boolean(group.attributes?.isInternalGroup),
    })),
  };
}

async function validateTestFlightConfig(params) {
  const { groupSelectors } = params;
  const config = resolveAppStoreConnectApiConfig();
  const token = createAppStoreConnectJwt(config);
  const groups = await resolveBetaGroups(token, config.appId, groupSelectors);
  log(`Validated TestFlight group(s): ${groups.map(formatBetaGroup).join(', ')}`);
  const hasExternalGroup = groups.some(group => group.attributes?.isInternalGroup === false);
  if (hasExternalGroup) {
    log('External TestFlight group selected; deploy will submit the build for beta review.');
  }
}

async function ensureManualAppStoreRelease(token, versionId, buildId) {
  return require('../../../scripts/deploy/ios-app-store-publication.cjs').ensurePublication({
    request: (route, init) => ascRequest(token, route, init), authorize: authorizePipelineRelease,
    versionId, buildId, requested: process.argv.includes('--automatic-publication'),
    pipeline: Boolean(process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID),
  });
}

async function updateAglitAppStoreName(token, appId, versionId, buildId) {
  if (String(appId) !== '6754395814') throw new Error('Exact Aglit iOS application required for store naming');
  if (![versionId, buildId].every(id => /^[A-Za-z0-9-]{1,100}$/.test(id || ''))) throw new Error('Exact iOS version and build identities required for store naming');
  const name = "Aglit: Your AI's Mini Computer";
  const selected = (await ascRequest(token, appendQuery(`/appStoreVersions/${versionId}`, {
    include: 'build', 'fields[appStoreVersions]': 'platform,appStoreState,build',
  }))).data;
  if (selected?.attributes?.platform !== 'IOS' || !EDITABLE_APP_STORE_VERSION_STATES.has(selected.attributes.appStoreState) || selected.relationships?.build?.data?.id !== buildId) throw new Error('Exact editable iOS build required before store naming');
  const infos = await ascRequest(token, appendQuery(`/apps/${appId}/appInfos`, { 'fields[appInfos]': 'appStoreState', limit: 200 }));
  // iOS and the Mac App Store share this app record and its app information. While the
  // other platform is in review, the next app information is locked, not editable.
  const next = (infos.data || []).filter(info => !['READY_FOR_SALE', 'REPLACED_WITH_NEW_INFO'].includes(info.attributes?.appStoreState));
  if (infos.links?.next || next.length !== 1 || !/^[A-Za-z0-9-]{1,100}$/.test(next[0].id || '')) throw new Error('One next app-information record required for Aglit store naming');
  const editable = EDITABLE_APP_STORE_VERSION_STATES.has(next[0].attributes.appStoreState);
  const localizations = await ascRequest(token, appendQuery(`/appInfos/${next[0].id}/appInfoLocalizations`, { 'fields[appInfoLocalizations]': 'locale,name', limit: 200 }));
  if (localizations.links?.next || !Array.isArray(localizations.data) || !localizations.data.length || !localizations.data.some(item => item.attributes?.locale === 'en-US') || localizations.data.some(item => item.type !== 'appInfoLocalizations' || !/^[A-Za-z0-9-]{1,100}$/.test(item.id || '') || typeof item.attributes?.locale !== 'string' || typeof item.attributes?.name !== 'string')) throw new Error('Complete Aglit app-name localizations required');
  for (const item of localizations.data) {
    if (item.attributes?.name !== name) {
      if (!editable) throw new Error(`Aglit store name is not set and app information is locked (${next[0].attributes.appStoreState}) by another platform's review`);
      await ascRequest(token, `/appInfoLocalizations/${item.id}`, {
        method: 'PATCH', body: JSON.stringify({ data: { type: 'appInfoLocalizations', id: item.id, attributes: { name } } }),
      });
    }
    const observed = (await ascRequest(token, `/appInfoLocalizations/${item.id}?fields[appInfoLocalizations]=locale,name`)).data;
    if (observed?.attributes?.name !== name || observed.attributes.locale !== item.attributes.locale) throw new Error('Aglit store name was not confirmed');
  }
  success(`App Store app-information name verified: ${name}`);
}

async function replaceOlderPendingAppStoreVersion({ token, config, version, build, buildId, observed, readWindow, requiredSubscriptions }) {
  if (String(config.appId) !== '6754395814') throw new Error('Exact Aglit iOS application required');
  const { planSupersession } = require('../../../scripts/deploy/ios-release-supersession.cjs');
  const selected = { version, build: String(build), buildId };
  const plan = planSupersession(observed, selected);
  const oldBuild = (await ascRequest(token, `/appStoreVersions/${plan.pending.id}/build`)).data;
  const oldBuildId = oldBuild?.id ?? null;
  if (oldBuild !== null && (!oldBuildId || oldBuild.type !== 'builds')) throw new Error('Original pending build identity unavailable');
  // planSupersession already requires a strictly newer marketing version.
  // Native build numbers belong to that version's train and may repeat across
  // trains (for example 1.3.14930 (402) -> 1.3.15066 (402)).
  if (oldBuild && (!/^[1-9][0-9]*$/.test(oldBuild.attributes?.version || '') || oldBuildId === selected.buildId)) throw new Error('A distinct processed replacement build is required');
  const assertOriginal = async () => {
    const authorization = await authorizePipelineRelease();
    if (authorization && (authorization.authorized !== true || authorization.submitForReview !== true || authorization.compileOnly === true)) throw new Error('Review replacement is not authorized by this release stage');
    const current = planSupersession(await readWindow(), selected);
    const linked = (await ascRequest(token, `/appStoreVersions/${plan.pending.id}/build`)).data;
    if (JSON.stringify(current) !== JSON.stringify(plan) || (linked?.id ?? null) !== oldBuildId) throw new Error('Pending release changed; preserve its current submission');
  };
  const submissions = await listReviewSubmissions(token, config.appId, PENDING_REVIEW_SUBMISSION_STATES);
  const matching = [];
  for (const submission of submissions) {
    const versions = await readReviewSubmissionVersions(token, submission.id);
    if (!versions.some(item => item.id === plan.pending.id)) continue;
    if (!/^[A-Za-z0-9-]{1,100}$/.test(submission.id || '')) throw new Error('Exact review submission identity required');
    if (versions.length !== 1 || versions[0].attributes?.platform !== 'IOS' || versions[0].attributes?.versionString !== plan.pending.version) throw new Error('Mixed or changed review submission must be preserved');
    const items = await ascRequest(token, appendQuery(`/reviewSubmissions/${submission.id}/items`, { include: 'appStoreVersion,subscriptionVersion,subscriptionGroupVersion', limit: 200 }));
    if (items.links?.next) throw new Error('A paginated review submission must be preserved');
    require('../../../scripts/deploy/apple-subscription-review.cjs').assertReviewItems(items.data, plan.pending.id, requiredSubscriptions);
    matching.push(submission);
  }
  if (matching.length > 1) throw new Error('Multiple active review submissions require reconciliation before replacement');
  // The selected IPA has already uploaded and completed processing. All
  // cancellation writes still use the normal per-request release authority.
  for (const submission of matching) {
    await assertOriginal();
    log(`Replacing pending iOS release ${plan.pending.version} (${plan.pending.id}, submission=${submission.id}) with processed ${version} (${build}, buildId=${buildId}).`);
    await ascRequest(token, `/reviewSubmissions/${submission.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ data: { type: 'reviewSubmissions', id: submission.id, attributes: { canceled: true } } }),
    });
  }
  if (matching.length) await waitForReviewSubmissionCancellation(token, config.appId);
  const authorization = await authorizePipelineRelease();
  if (authorization && (authorization.authorized !== true || authorization.submitForReview !== true || authorization.compileOnly === true)) throw new Error('Review replacement authority changed');
  const after = planSupersession(await readWindow(), selected);
  if (after.pending.id !== plan.pending.id || after.pending.version !== plan.pending.version || !EDITABLE_APP_STORE_VERSION_STATES.has(after.pending.state)) throw new Error('Canceled release is not yet editable; preserve the processed replacement');
  const linked = (await ascRequest(token, `/appStoreVersions/${plan.pending.id}/build`)).data;
  if ((linked?.id ?? null) !== oldBuildId) throw new Error('Original pending build changed during cancellation');
  // Reuse Apple's one editable release slot. Do not delete a version, its
  // metadata or an uploaded build merely to create the next version number.
  const updated = await ascRequest(token, `/appStoreVersions/${plan.pending.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ data: { type: 'appStoreVersions', id: plan.pending.id, attributes: { versionString: version } } }),
  });
  if (updated?.data?.id !== plan.pending.id || updated.data.attributes?.versionString !== version) throw new Error('Replacement App Store release slot was not confirmed');
  return updated.data;
}

async function submitAppStoreVersionForReview(params) {
  const { version, build } = params;
  if (typeof globalThis.fetch !== 'function') {
    throw new Error('App Store review submit requires Node.js with global fetch (Node 18+).');
  }

  const config = resolveAppStoreConnectApiConfig();
  let token = createAppStoreConnectJwt(config);
  const readWindow=params.packageRelease?async editableVersionId=>{
    const reader=require('../../../scripts/deploy/ios-release-window.cjs');
    return reader.readReleaseWindow(reader.createReadOnlyClient(config),{version,build:String(build)},editableVersionId);
  }:null;
  // Processing is read-only and must finish before cancellation or metadata
  // changes. A failed new build leaves the existing review untouched.
  const processedBuild = await waitForProcessedBuild(
    () => createAppStoreConnectJwt(config), config.appId, version, build
  );
  if(params.packageRelease){
    const uploadCustody=require('./ios-package-upload.cjs');
    const selected=uploadCustody.packageSource(params.sourceReceipt).built;
    if(selected.version!==version||selected.platform!=='ios')throw Error('Exact saved iOS release required before review submission');
    const native=assertExportedIpaApnsEnvironment(selected.artifact);
    if(native.version!==version||String(native.build)!==String(build)||native.bundleId!=='ai.aglit.mobile'||!(await uploadCustody.packageUpload(params.sourceReceipt,selected.artifact,native)).uploaded)throw Error('Exact completed iOS upload required before review submission');
  }
  token = createAppStoreConnectJwt(config);
  const reviewCompliance = require('../../../scripts/deploy/apple-subscription-review.cjs');
  const reviewRequest = (route, init) => ascRequest(token, route, init);
  const requiredSubscriptions = await reviewCompliance.subscriptionReviewPlan(reviewRequest, String(config.appId));
  let replacementVersion;
  if(readWindow){
    const observed=await readWindow();
    if(observed.selected)return {state:observed.state,versionId:observed.versionId,buildId:observed.buildId,exactSelectedBuild:true};
    if (observed.eligible && observed.editableVersionId) replacementVersion = { id: observed.editableVersionId };
    else if (!observed.eligible) replacementVersion = await replaceOlderPendingAppStoreVersion({token,config,version,build,buildId:processedBuild.id,observed,readWindow,requiredSubscriptions});
  }
  const reconciliation = readWindow?{}:await reconcilePendingAppStoreReleases({
    token,
    appId: config.appId,
    targetVersionString: version,
  });
  const targetState = reconciliation.targetVersion?.attributes?.appStoreState;
  if (APPROVED_OR_LIVE_APP_STORE_VERSION_STATES.has(targetState)) {
    success(
      `App Store version ${version} is already approved or live (state=${targetState}); preserving it.`
    );
    return { submissionId: null, state: targetState, alreadyComplete: true };
  }
  let existingTargetSubmission = reconciliation.targetSubmission;
  if (existingTargetSubmission?.attributes?.state === 'UNRESOLVED_ISSUES') {
    // Apple rejects resubmission of this review record even after a new build
    // is attached. Cancel it so the corrected version gets a fresh submission.
    log('Canceling unresolved App Store review submission before resubmission...');
    await ascRequest(token, `/reviewSubmissions/${existingTargetSubmission.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        data: {
          type: 'reviewSubmissions',
          id: existingTargetSubmission.id,
          attributes: { canceled: true },
        },
      }),
    });
    await waitForReviewSubmissionCancellation(token, config.appId);
    existingTargetSubmission = null;
  }
  const existingTargetState = existingTargetSubmission?.attributes?.state;
  if (existingTargetSubmission && existingTargetState !== 'READY_FOR_REVIEW') {
    success(
      `App Store version ${version} already has a pending review submission (state=${existingTargetState || 'unknown'}); preserving it.`
    );
    return {
      submissionId: existingTargetSubmission.id,
      state: existingTargetState || 'unknown',
      alreadyComplete: true,
    };
  }
  const appStoreVersion = replacementVersion || await findOrCreateAppStoreVersion(token, config.appId, version,{preserveExisting:Boolean(readWindow)});
  token = createAppStoreConnectJwt(config);
  if(readWindow && !(await readWindow(appStoreVersion.id)).eligible) throw new Error('App Store release changed before replacement attachment');
  await updateBuildExportCompliance(token, processedBuild.id);

  await attachBuildToVersion(token, appStoreVersion.id, processedBuild.id);
  if(readWindow){
    const attached=await readWindow(appStoreVersion.id);
    if(!attached.eligible||attached.buildId!==processedBuild.id)throw new Error('Exact replacement build was not confirmed');
  }
  if (params.packageRelease) await updateAglitAppStoreName(token, config.appId, appStoreVersion.id, processedBuild.id);
  const authorization=await authorizePipelineRelease();
  let releaseType;
  if(authorization?.submitForReview===true||process.argv.includes('--automatic-publication'))releaseType=await ensureManualAppStoreRelease(token, appStoreVersion.id, processedBuild.id);
  await updateAppStoreReleaseNotes(token, appStoreVersion.id);
  await reviewCompliance.updateSubscriptionLegalMetadata(reviewRequest, appStoreVersion.id);
  await updateAppReviewNotes(ascRequest, token, appStoreVersion.id);

  if(authorization?.submitForReview===true||process.argv.includes('--automatic-publication'))releaseType=await ensureManualAppStoreRelease(token, appStoreVersion.id, processedBuild.id);

  if (existingTargetSubmission) {
    await reviewCompliance.includeSubscriptions(reviewRequest, existingTargetSubmission.id, appStoreVersion.id, requiredSubscriptions);
    log('Resuming existing App Store review submission...');
    const resumed = await ascRequest(token, `/reviewSubmissions/${existingTargetSubmission.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        data: {
          type: 'reviewSubmissions',
          id: existingTargetSubmission.id,
          attributes: {
            submitted: true,
          },
        },
      }),
    });
    const resumedState = resumed?.data?.attributes?.state || 'unknown';
    success(
      `Resumed App Store review submission (submission=${existingTargetSubmission.id}, state=${resumedState})`
    );
    return { submissionId: existingTargetSubmission.id, state: resumedState, resumed: true, buildId: processedBuild.id, ...(releaseType?{releaseType}:{}) };
  }

  log('Creating App Store review submission...');
  const submission = await ascRequest(token, '/reviewSubmissions', {
    method: 'POST',
    body: JSON.stringify({
      data: {
        type: 'reviewSubmissions',
        relationships: {
          app: {
            data: { type: 'apps', id: config.appId },
          },
        },
      },
    }),
  });
  const submissionId = submission?.data?.id;
  if (!submissionId) {
    throw new Error(`Review submission response missing id: ${JSON.stringify(submission)}`);
  }

  log('Adding iOS app version to review submission...');
  await ascRequest(token, '/reviewSubmissionItems', {
    method: 'POST',
    body: JSON.stringify({
      data: {
        type: 'reviewSubmissionItems',
        relationships: {
          reviewSubmission: {
            data: { type: 'reviewSubmissions', id: submissionId },
          },
          appStoreVersion: {
            data: { type: 'appStoreVersions', id: appStoreVersion.id },
          },
        },
      },
    }),
  });

  await reviewCompliance.includeSubscriptions(reviewRequest, submissionId, appStoreVersion.id, requiredSubscriptions);
  log('Submitting App Store review submission...');
  const submitted = await ascRequest(token, `/reviewSubmissions/${submissionId}`, {
    method: 'PATCH',
    body: JSON.stringify({
      data: {
        type: 'reviewSubmissions',
        id: submissionId,
        attributes: {
          submitted: true,
        },
      },
    }),
  });

  const state = submitted?.data?.attributes?.state || 'unknown';
  success(`iOS app submitted for App Review (submission=${submissionId}, state=${state})`);
  return { submissionId, state, buildId: processedBuild.id, ...(releaseType?{releaseType}:{}) };
}

async function clearSupersededPendingReleases(params) {
  const { version, dryRun = false } = params;
  if (typeof globalThis.fetch !== 'function') {
    throw new Error('App Store cleanup requires Node.js with global fetch (Node 18+).');
  }

  const config = resolveAppStoreConnectApiConfig();
  const token = createAppStoreConnectJwt(config);
  const result = await reconcilePendingAppStoreReleases({
    token,
    appId: config.appId,
    targetVersionString: version,
    dryRun,
  });
  const targetState = result.targetVersion?.attributes?.appStoreState || 'not-created';
  const summary = [
    `target=${version}`,
    `targetState=${targetState}`,
    `supersededReviews=${result.canceled.length}`,
    `supersededVersions=${result.deleted.length}`,
    `preservedVersions=${result.preservedVersions.length}`,
    `preservedEmptyReviews=${result.preservedEmpty.length}`,
    `preservedUnknownReviews=${result.preserved.length}`,
  ].join(', ');
  if (dryRun) {
    success(`App Store pending release inspection complete (${summary})`);
  } else {
    success(`App Store pending release cleanup complete (${summary})`);
  }
  return result;
}

async function maybeTriggerAgenticAppStoreSubmit(params) {
  const { enabled, ipaPath, version, build } = params;
  if (!enabled) return null;

  if (typeof globalThis.fetch !== 'function') {
    error('Agentic submit requires Node.js with global fetch (Node 18+).');
    error('Upgrade Node or disable --agentic-submit.');
    return null;
  }

  const baseUrl =
    process.env.AGLIT_API_URL ||
    `http://127.0.0.1:${process.env.SERVER_PORT || process.env.PORT || '49117'}`;

  const executorEmployeeId = process.env.AGLIT_DEPLOY_EMPLOYEE_ID || 'root-agent';
  const targetEmployeeId = process.env.AGLIT_DEPLOY_TARGET_EMPLOYEE_ID || executorEmployeeId;

  const whatsNew =
    process.env.IOS_WHATS_NEW ||
    (process.env.IOS_WHATS_NEW_FILE && fs.existsSync(process.env.IOS_WHATS_NEW_FILE)
      ? fs.readFileSync(process.env.IOS_WHATS_NEW_FILE, 'utf8')
      : null);

  const notesBlock = whatsNew
    ? `\n\nWhat's New text to apply:\n---\n${whatsNew.trim()}\n---\n`
    : "\n\nWhat's New text: (not provided) — ask me for the release notes if needed.\n";

  const initialText = [
    'Go to https://appstoreconnect.apple.com/, sign in, and submit the latest iOS build for review.',
    '',
    `App details:`,
    `- Version: ${version}`,
    `- Build: ${build ?? 'unknown'}`,
    `- IPA path (already built): ${ipaPath}`,
    '',
    'Steps:',
    '1) Navigate to My Apps → Aglit AI → iOS.',
    '2) Confirm the latest build is available for this version.',
    '   - If it is NOT available, upload the IPA (you may use Transporter or terminal upload).',
    '3) Update the "What\'s New" section for this version.',
    '4) Select the latest build, save changes, and submit for App Review.',
    '',
    'Constraints:',
    '- Do not paste or request passwords in chat. Use the signed-in browser session / OS keychain.',
    '- If you hit 2FA or a permission gate, stop and ask me for the next manual step.',
    '',
    notesBlock,
    'When submission is complete, reply with EXACTLY this line (case-sensitive):',
    'App has been submitted',
    '',
    'If you cannot complete submission, reply with EXACTLY this line:',
    'App submission blocked',
    '',
    'Then include a short explanation + where you got blocked.',
  ].join('\n');

  const sessionId = `mobile-deploy-ios-${Date.now()}`;
  const requestBody = {
    jsonrpc: '2.0',
    id: `deploy-ios-agentic-${Date.now()}`,
    params: {
      name: 'p1_system_create_chat',
      arguments: {
        initial_text: initialText,
        employee_id: targetEmployeeId,
        enable_agent_mode: true,
        reason: 'CI: App Store Connect submit for review',
      },
    },
    context: { sessionId, employeeId: executorEmployeeId },
  };

  log(`Starting agentic App Store submission chat via ${baseUrl} (executor=${executorEmployeeId})...`);

  let parsed;
  try {
    parsed = await executeToolIpc(executorEmployeeId, requestBody, 60000);
  } catch (ipcError) {
    error(`Agentic submit failed: ${ipcError.message || ipcError}`);
    return null;
  }

  if (parsed?.error) {
    error(`Agentic submit failed: ${parsed.error.message || JSON.stringify(parsed.error)}`);
    return null;
  }

  const createdSessionId = parsed?.result?._meta?.sessionId || null;
  success(
    `Agentic App Store submission started${createdSessionId ? ` (sessionId=${createdSessionId})` : ''}`
  );
  if (!createdSessionId) {
    error('Agentic submit did not return a sessionId. Cannot verify submission status.');
    return null;
  }

  const timeoutMs = process.env.AGLIT_AGENTIC_SUBMIT_TIMEOUT_MS
    ? Number(process.env.AGLIT_AGENTIC_SUBMIT_TIMEOUT_MS)
    : 30 * 60 * 1000;
  const pollIntervalMs = process.env.AGLIT_AGENTIC_SUBMIT_POLL_MS
    ? Number(process.env.AGLIT_AGENTIC_SUBMIT_POLL_MS)
    : 15 * 1000;

  const confirmed = await waitForAgenticSubmissionConfirmation({
    baseUrl,
    executorEmployeeId,
    targetEmployeeId,
    createdSessionId,
    timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : 30 * 60 * 1000,
    pollIntervalMs: Number.isFinite(pollIntervalMs) ? pollIntervalMs : 15 * 1000,
  });

  if (!confirmed) {
    throw new Error(
      'Agentic submission did not confirm "App has been submitted" before timeout. Failing deploy.'
    );
  }

  return createdSessionId;
}

async function waitForAgenticSubmissionConfirmation(params) {
  const {
    baseUrl,
    executorEmployeeId,
    targetEmployeeId,
    createdSessionId,
    timeoutMs = 30 * 60 * 1000,
    pollIntervalMs = 15 * 1000,
  } = params;

  const deadline = Date.now() + timeoutMs;
  const confirmationText = 'App has been submitted';
  const failureText = 'App submission blocked';

  async function viewChat() {
    const requestBody = {
      jsonrpc: '2.0',
      id: `deploy-ios-view-chat-${Date.now()}`,
      params: {
        name: 'p1_system_view_chat',
        arguments: {
          employee_id: targetEmployeeId,
          session_id: createdSessionId,
          limit: 50,
          reason: 'Check App Store Connect submission status',
        },
      },
      context: { sessionId: `deploy-ios-poll-${createdSessionId}`, employeeId: executorEmployeeId },
    };

    let parsed;
    try {
      parsed = await executeToolIpc(executorEmployeeId, requestBody, 60000);
    } catch (ipcError) {
      throw new Error(`Polling view_chat failed: ${ipcError.message || ipcError}`);
    }

    if (parsed?.error) {
      throw new Error(
        `Polling view_chat failed: ${parsed.error.message || JSON.stringify(parsed.error)}`
      );
    }

    return parsed?.result ?? null;
  }

  while (Date.now() < deadline) {
    const result = await viewChat();
    const summaryText = (result?.content || [])
      .map(block => (block && block.type === 'text' ? block.text : ''))
      .filter(Boolean)
      .join('\n');

    const entries = Array.isArray(result?._meta?.entries) ? result._meta.entries : [];
    const combined = [
      summaryText,
      ...entries.map(e => (e && typeof e.content === 'string' ? e.content : '')).filter(Boolean),
    ].join('\n');

    if (combined.includes(confirmationText)) {
      success(`Agent confirmed: "${confirmationText}"`);
      return true;
    }

    if (combined.includes(failureText)) {
      error(`Agent reported: "${failureText}"`);
      return false;
    }

    await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
  }

  return false;
}

function commitAndTag(version, build) {
  log('Committing version bump...');

  const packageDir = path.join(__dirname, '..');

  try {
    const runGitStep = command => run(command, { cwd: packageDir, allowFail: true });
    const lockfileStatus = run('git status --porcelain -- ../../pnpm-lock.yaml', {
      cwd: packageDir,
      allowFail: true,
      silent: true,
    });
    if (typeof lockfileStatus !== 'string' || lockfileStatus.trim().length > 0) {
      log(
        'Skipping post-deploy version commit because pnpm-lock.yaml has unrelated or unstaged changes; the App Store deployment remains successful.'
      );
      return false;
    }
    // Commit the version bump and build number
    if (
      runGitStep(
        `git add package.json app.json ios/AglitAI/Info.plist ios/AglitAI.xcodeproj/project.pbxproj`
      ) === null ||
      runGitStep(
        `git commit -m "chore(mobile): bump iOS version to ${version} build ${build} [skip ci]"`
      ) === null
    ) {
      log('Skipping tag/push because post-deploy version commit could not be created.');
      return false;
    }

    // Create and push tag
    if (
      runGitStep(`git tag mobile-ios-v${version}`) === null ||
      runGitStep('git push origin master') === null ||
      runGitStep(`git push origin mobile-ios-v${version}`) === null
    ) {
      log('Post-deploy tag/push did not complete; the App Store deployment remains successful.');
      return false;
    }

    success('Version committed and pushed');
    return true;
  } catch (err) {
    log(
      `Post-deploy git step failed after iOS submission completed: ${err instanceof Error ? err.message : String(err)}`
    );
    return false;
  }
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
  --build-only       - Build without upload, version bump or Git commit/push
  --upload-only      - Upload from an explicitly selected output directory
  --output-dir <path> - Durable archive/export directory (AGLIT_IOS_OUTPUT_DIR)
  --clean            - Explicitly clean the selected compiler cache before building
  --skip-clean       - Preserve compiler outputs (the default)
  --submit-only      - Submit current version/build without rebuilding or uploading
  --automatic-publication - Publish after Apple approval; requires review submission
  --clear-superseded-releases - Clear only superseded pending App Store releases
  --skip-version-bump - Rebuild/upload the current version/build without bumping metadata
  --fresh-build-number - Admitted Package CD build only: reserve an ASC-checked iOS build, preserving marketing/source metadata
  --submit-for-review - Submit uploaded build for App Review (default)
  --no-submit-for-review - Upload to TestFlight without submitting for public App Review
  --testflight       - Add uploaded build to TestFlight groups (default unless --no-testflight)
  --no-testflight    - Skip TestFlight group assignment
  --testflight-groups <names-or-ids> - Comma-separated TestFlight group names or IDs
  --submit-beta-review - Submit external TestFlight build for beta review (default with --testflight)
  --no-submit-beta-review - Skip external TestFlight beta review
  --testflight-internal-only - Require actual internal build/group availability; never submit external review
  --package-build-receipt <path> - Bind upload/resume to saved source/IPA bytes; with --submit-only explicitly recover a previously proven successful upload
  --agentic-submit   - Fallback: use local Aglit/Computer Use to submit in App Store Connect UI
  --skip-git         - Skip git commit/tag/push

Examples:
  pnpm run deploy:ios                 # Build, upload, submit for App Review, and add to TestFlight
  pnpm run deploy:ios minor           # Minor version bump
  pnpm run deploy:ios -- --build-only # Build IPA without uploading
  pnpm run deploy:ios -- --skip-version-bump --skip-clean # Resume interrupted build
  pnpm run deploy:ios -- --no-submit-for-review # TestFlight-only deployment
  pnpm run deploy:ios -- --testflight --testflight-groups "Internal Testers,External Testers"
  pnpm run deploy:ios -- --dry-run    # Test without changes

This command will:
1. Bump the version in package.json and app.json
2. Increment the build number in Info.plist
3. Build iOS archive with Xcode, reusing the selected compiler cache
4. Export IPA for App Store distribution
5. Upload to App Store Connect (unless --build-only)
6. Commit and push the version bump

Requirements:
- Xcode installed (with command line tools)
- Apple Developer account (Team ID: JXF6MR68Q8)
- Environment variables:
  * APPLE_ID - Your Apple ID email
  * APPLE_APP_SPECIFIC_PASSWORD - App-specific password from appleid.apple.com
- Optional overrides:
  * APPLE_TEAM_ID - Override the default Team ID
  * ASC_APP_ID, ASC_ISSUER_ID, ASC_KEY_ID, ASC_KEY_PATH - Required for --submit-for-review
  * IOS_TESTFLIGHT_GROUPS - Comma-separated TestFlight group names or IDs for --testflight
  * IOS_WHATS_NEW or IOS_WHATS_NEW_FILE - Optional release notes for --submit-for-review
- Valid signing certificates in Keychain
- Provisioning profiles configured in Xcode
`);
}

async function main() {
  require('./resolve-xcode.cjs').selectXcode();
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    showHelp();
    return;
  }

  const isDryRun = args.includes('--dry-run') || args.includes('-n');
  if (!isDryRun && rerunUnderHeavyDeployLease(args)) {
    return;
  }
  if(process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID&&(await authorizePipelineRelease())?.compileOnly===true)throw Error('Compilation-only Pipeline jobs cannot sign or upload');
  const buildOnly = args.includes('--build-only');
  const importIndex = args.indexOf('--import-unsigned-archive');
  const importedArchive = importIndex < 0 ? null : args[importIndex + 1];
  if (importIndex >= 0 && (!importedArchive || !buildOnly || args.includes('--upload-only') || args.includes('--submit-only') || !args.includes('--skip-version-bump') || (!process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID && !process.env.AGLIT_IOS_RETAINED_RELEASE_RECEIPT && !process.env.AGLIT_IOS_CLI_CLOUD_SCOPE))) {
    throw new Error('Unsigned archive import requires an authorized frozen build-only export');
  }
  if (process.env.AGLIT_IOS_RETAINED_RELEASE_RECEIPT) await authorizePipelineRelease();
  const uploadOnly = args.includes('--upload-only');
  const submitOnly = args.includes('--submit-only');
  const packageReceipt = getArgValue(args, '--package-build-receipt');
  const internalOnly = args.includes('--testflight-internal-only');
  if (args.includes('--package-build-receipt') && (!packageReceipt || packageReceipt.startsWith('--'))) throw new Error('--package-build-receipt requires the exact saved receipt path');
  if (packageReceipt && (!uploadOnly && !submitOnly || buildOnly || importedArchive || !args.includes('--skip-git'))) throw new Error('Package receipt requires an upload/distribution-only --skip-git invocation');
  if (internalOnly && (resolveSubmitForReview(args) || args.includes('--submit-beta-review'))) throw new Error('Internal TestFlight distribution cannot submit App Store or external beta review');
  const clearSupersededReleasesOnly = args.includes('--clear-superseded-releases');
  const skipGit = buildOnly || args.includes('--skip-git');
  const skipVersionBump = buildOnly || args.includes('--skip-version-bump');
  const freshBuildNumber = args.includes('--fresh-build-number');
  if (freshBuildNumber && (!buildOnly || !skipVersionBump || !skipGit || importedArchive)) throw new Error('--fresh-build-number requires a local --build-only --skip-version-bump --skip-git run');
  if(freshBuildNumber && (!/^[a-f0-9]{40}$/.test(process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT||'') || execFileSync('git',['rev-parse','HEAD'],{cwd:repoRoot,encoding:'utf8',timeout:5000,maxBuffer:65536}).trim()!==process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT))throw new Error('Fresh iOS build numbers require the exact admitted Package CD release source');
  if((process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==undefined||process.env.AGLIT_MOBILE_PACKAGE_SOURCE_COMMIT!==undefined)&&!packageReceipt&&!freshBuildNumber)throw new Error('Mobile CD requires an exact package receipt or fresh native build identity');
  const skipClean = !shouldCleanIosBuild(args);
  const submitForReviewRequested = resolveSubmitForReview(args);
  const submitForReview = !buildOnly && submitForReviewRequested;
  if(args.includes('--automatic-publication')&&!submitForReview)throw new Error('Automatic publication requires App Store review submission');
  if(submitForReview&&(process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID||args.includes('--automatic-publication'))){
    const authorization=await authorizePipelineRelease();
    if(process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID&&authorization?.pairedMobileRelease!==true&&authorization?.submitForReview!==true)throw new Error('App Store target is not authorized for this Pipeline release');
    require('../../../scripts/deploy/ios-app-store-publication.cjs').publicationType(authorization,args.includes('--automatic-publication'),Boolean(process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID));
  }
  const submitToTestFlight =
    !args.includes('--no-testflight') &&
    !buildOnly &&
    process.env.IOS_SUBMIT_TESTFLIGHT !== '0' &&
    process.env.IOS_SUBMIT_TESTFLIGHT !== 'false';
  if (internalOnly && !submitToTestFlight) throw new Error('Internal package distribution requires enabled TestFlight submission');
  const submitBetaReview =
    !internalOnly && !args.includes('--no-submit-beta-review') &&
    (submitToTestFlight ||
      args.includes('--submit-beta-review') ||
      process.env.IOS_SUBMIT_BETA_REVIEW === '1');
  const testFlightGroupSelectors = parseTestFlightGroupSelectors(args);
  const agenticSubmit = args.includes('--agentic-submit') || process.env.IOS_AGENTIC_SUBMIT === '1';
  const versionType = args.find(arg => ['patch', 'minor', 'major'].includes(arg)) || 'patch';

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
  if (submitOnly) {
    log('📨 Submit only - using current version/build already uploaded to App Store Connect');
  }
  if (clearSupersededReleasesOnly) {
    log('🧹 Cleanup only - reconciling superseded App Store pending releases');
  }
  if (submitForReview) {
    log('Will submit iOS build for App Review through App Store Connect API');
  }
  if (submitToTestFlight) {
    log(
      `Will submit iOS build to TestFlight${
        testFlightGroupSelectors.length ? ` for groups: ${testFlightGroupSelectors.join(', ')}` : ''
      }`
    );
  }
  if (agenticSubmit) {
    log('Will use local Aglit/Computer Use fallback for App Store Connect submission');
  }
  if (skipGit) {
    log('Skipping git commit/tag/push');
  }
  if (skipVersionBump) {
    log(freshBuildNumber ? 'Preserving marketing version and reserving a fresh iOS build number' : 'Reusing current iOS version/build without bumping metadata');
  }
  if (skipClean) {
    log('Preserving existing Xcode intermediates for interrupted-build resume');
  }

  if (buildOnly && (args.includes('--submit-for-review') || submitToTestFlight || agenticSubmit)) {
    error(
      '--submit-for-review/--testflight/--agentic-submit cannot be combined with --build-only.'
    );
    process.exit(1);
  }
  if (submitOnly && buildOnly) {
    error('--submit-only cannot be combined with --build-only.');
    process.exit(1);
  }
  if (submitOnly && uploadOnly) {
    error('--submit-only cannot be combined with --upload-only.');
    process.exit(1);
  }
  if (skipVersionBump && (uploadOnly || submitOnly)) {
    error('--skip-version-bump is only valid for build/upload runs.');
    process.exit(1);
  }

  if (clearSupersededReleasesOnly && (buildOnly || uploadOnly || submitOnly)) {
    error('--clear-superseded-releases cannot be combined with build/upload/submit-only modes.');
    process.exit(1);
  }

  if (clearSupersededReleasesOnly) {
    await clearSupersededPendingReleases({
      version: getCurrentVersion(),
      dryRun: isDryRun,
    });
    return;
  }

  if (recoveryReceipt) {
    if (agenticSubmit || !internalOnly || !submitOnly || !submitToTestFlight || submitForReview) throw new Error('Saved artifact recovery supports internal TestFlight distribution only');
    const output = resolveReleaseOutput({args:rawArgs,repoRoot,uploadOnly:true});
    const ipa = path.join(output, `${SCHEME}.ipa`);
    const identity = assertExportedIpaApnsEnvironment(ipa);
    await require('./ios-package-upload.cjs').packageUpload(packageReceipt, ipa, identity);
    if (isDryRun) { log(`Validated saved IPA ${identity.version} (${identity.build}); no upload or distribution performed`); return; }
    requestHeavyDeployLeaseRelease('saved artifact validation complete');
    await submitBuildToTestFlight({...identity,groupSelectors:testFlightGroupSelectors,submitBetaReview:false,internalOnly:true});
    return;
  }

  if (importedArchive) {
    const output = resolveReleaseOutput({args:rawArgs,repoRoot,version:getCurrentVersion(),build:getCurrentBuildNumber()});
    await validateImportedUnsignedArchive(importedArchive,output,getCurrentVersion(),getCurrentBuildNumber());
    if (!isDryRun) {
      await ensureImportedArchiveNfcCapability();
      await ensureImportedArchiveDistributionProfiles();
    }
  }
  if (!importedArchive && !isDryRun && !uploadOnly && !submitOnly) {
    const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
    if (require('../../../scripts/deploy/ios-compiled-resources.cjs').readCompiledResources(repoRoot, source)) {
      // Device-product archives use the same exact local distribution profiles
      // as imported archives. Refresh those receipts before compiler admission.
      await ensureImportedArchiveDistributionProfiles();
    }
  }
  const signingConfig = resolveSigningConfig();

  // Check if we're in the right directory
  if (!fs.existsSync(PACKAGE_JSON_PATH)) {
    error('Run this script from the mobile-app package directory');
    process.exit(1);
  }

  // Check if iOS project exists
  if (!importedArchive && !fs.existsSync(path.join(IOS_PROJECT_PATH, WORKSPACE))) {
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
    preflightIosSigning(signingConfig);
    if (isDryRun) {
      // Dry run - just show what would happen
      const currentVersion = getCurrentVersion();
      const currentBuild = getCurrentBuildNumber();
      log(`Current version: ${currentVersion} (build ${currentBuild})`);
      const [major, minor, patch] = currentVersion.split('.').map(Number);
      const nextVersion = skipVersionBump
        ? currentVersion
        : versionType === 'major'
          ? `${major + 1}.0.0`
          : versionType === 'minor'
            ? `${major}.${minor + 1}.0`
            : `${major}.${minor}.${patch + 1}`;
      const nextBuild = skipVersionBump ? currentBuild : currentBuild + 1;
      log(
        freshBuildNumber
          ? `Would reserve an ASC-checked build number for ${currentVersion}; no source marketing version changes`
          : skipVersionBump
            ? `Would reuse current version/build: ${nextVersion} (build ${nextBuild})`
            : `Would bump to: ${nextVersion} (build ${nextBuild})`
      );
      log(
        signingConfig.hasDistributionProfiles
          ? `Using manual App Store export profiles:\n${Object.entries(
              signingConfig.distributionProfiles
            )
              .map(([targetBundleId, profile]) => `- ${targetBundleId}: ${profile.name}`)
              .join('\n')}`
          : 'Manual App Store export profiles not found; export would use automatic signing.'
      );

      if (!uploadOnly) {
        if (!skipClean && !importedArchive) log('Would clean the selected compiler cache');
        log('Would create iOS archive');
        log('Would export IPA for App Store');
      }

      if (!buildOnly) {
        const ascUploadConfig = resolveAppStoreConnectUploadConfig();
        log(
          ascUploadConfig
            ? `Would upload to App Store Connect using ASC API key ${ascUploadConfig.keyId}`
            : 'Would upload to App Store Connect using Apple ID fallback credentials'
        );
        if (submitForReview) {
          log('Would submit the uploaded build for App Review via App Store Connect API');
        }
        if (submitToTestFlight) {
          log('Would add the uploaded build to TestFlight groups');
          await validateTestFlightConfig({ groupSelectors: testFlightGroupSelectors });
          if (submitBetaReview) {
            log('Would submit external TestFlight build for beta review when required');
          }
        }
        if (agenticSubmit) {
          log('Would start local Aglit/Computer Use App Store Connect submission fallback');
        }
      }

      log('Would commit and push changes');

      success('Dry run completed - no changes made');
      return;
    }

    // 1. Bump version and build number (unless upload-only)
    let newVersion = getCurrentVersion();
    let newBuild;
    if (!uploadOnly && !submitOnly && !skipVersionBump) {
      newVersion = bumpVersion(versionType);
      updateXcodeMarketingVersion(newVersion);
      newBuild = incrementBuildNumber();
    } else if (skipVersionBump) {
      newBuild = getCurrentBuildNumber();
    }

    // 2. Build (unless upload-only)
    let ipaPath;
    if (!uploadOnly && !submitOnly) {
      if (!importedArchive) prepareNativeComputerLibraries();
      if (freshBuildNumber) newBuild = await reserveFreshBuildNumber(newVersion);
      const nativeInputs = importedArchive ? null : preserveNativeBuildInputs(freshBuildNumber);
      try {
        if (!importedArchive) {
          try { prepareIosPods(); } finally { nativeInputs.capture(); }
        }
        if (freshBuildNumber) {
          if((process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==undefined||process.env.AGLIT_MOBILE_PACKAGE_SOURCE_COMMIT!==undefined))nativeInputs.applyBuildIdentity(newVersion,newBuild);
          else nativeInputs.applyBuildNumber(newBuild);
        }
        const exportPath = resolveReleaseOutput({ args: rawArgs, repoRoot, version: newVersion, build: newBuild ?? getCurrentBuildNumber() });
        reserveReleaseOutput(exportPath, { version: newVersion, build: newBuild ?? getCurrentBuildNumber() });
        log(`Durable release output: ${exportPath}`);


        let archivePath;
        if (importedArchive) {
          archivePath = await validateImportedUnsignedArchive(importedArchive,exportPath,newVersion,newBuild);
          await authorizePipelineRelease();
        } else archivePath = buildArchive(exportPath, signingConfig, { clean: !skipClean, nativeInputs });
        if (importedArchive) signImportedArchive(archivePath, exportPath, signingConfig);
        ipaPath = exportArchive(archivePath, exportPath, signingConfig,buildOnly?{version:newVersion,build:newBuild}:undefined);
      } finally {
        nativeInputs?.restore();
      }
    } else if (uploadOnly) {
      // Use only the explicitly selected IPA
      const exportPath = resolveReleaseOutput({ args: rawArgs, repoRoot, uploadOnly: true });
      ipaPath = path.join(exportPath, `${SCHEME}.ipa`);

      if (!fs.existsSync(ipaPath)) {
        error('No IPA found to upload. Run without --upload-only to build first.');
        process.exit(1);
      }

      log(`Using existing IPA: ${ipaPath}`);
    } else {
      log(`Using current version/build: ${newVersion} (${getCurrentBuildNumber()})`);
    }

    let packageUpload;
    if (packageReceipt) {
      if (submitOnly) ipaPath = path.join(resolveReleaseOutput({args:rawArgs,repoRoot,uploadOnly:true}), `${SCHEME}.ipa`);
      const identity = assertExportedIpaApnsEnvironment(ipaPath);
      packageUpload = await require('./ios-package-upload.cjs').packageUpload(packageReceipt, ipaPath, identity);
      newVersion = identity.version;
      newBuild = identity.build;
    }

    // 3. Security scan before any upload step.
    if (!submitOnly) {
      securityScanReleaseArtifact(ipaPath);
    }

    // 3. Upload to App Store (unless build-only)
    if (!buildOnly) {
      // Local archive, export/signing and security scanning are complete.
      // Upload and Apple processing must not occupy the shared CPU build slot.
      requestHeavyDeployLeaseRelease('local heavy work complete');
      if (!submitOnly && !packageUpload?.uploaded) {
        await packageUpload?.begin();
        const finishUpload=startStage('mobile-ios','store-upload');
        let uploadedArtifact;
        try{uploadedArtifact=await uploadToAppStore(ipaPath);finishUpload('succeeded');}catch(error){finishUpload('failed');throw error;}
        await packageUpload?.complete();
        newVersion = uploadedArtifact.version;
        newBuild = uploadedArtifact.build;
      }
      if (submitToTestFlight && submitForReview) {
        const destination=resolveReleaseOutput({args:rawArgs,repoRoot,uploadOnly:true});
        const recordTargets=prepareStoreTargetsReceipt(destination,newVersion,String(newBuild??getCurrentBuildNumber()));
        const targets=[['testflight',()=>submitBuildToTestFlight({version:newVersion,build:newBuild??getCurrentBuildNumber(),groupSelectors:testFlightGroupSelectors,submitBetaReview:packageReceipt?false:submitBetaReview,internalOnly:internalOnly||Boolean(packageReceipt)})],['app-store',()=>submitAppStoreVersionForReview({version:newVersion,build:newBuild??getCurrentBuildNumber(),packageRelease:Boolean(packageReceipt),sourceReceipt:packageReceipt})]];
        const executeTarget=async([target,operation])=>{
          const finish=require('../../../scripts/deploy/build-stage.cjs').startStage('mobile-ios',target==='testflight'?'testflight-distribution':'app-store-review-submission');
          try{const result=await operation();if(target==='app-store'&&(result?.state==='unknown'||!result?.exactSelectedBuild&&(result?.alreadyComplete||!result?.submissionId)))throw new Error('App Store target needs exact selected-build submission verification; preserve the existing review');finish('succeeded');return result;}catch(error){finish('failed');throw error;}
        };
        let outcomes;
        const targetAuthorization=await authorizePipelineRelease();
        if(packageReceipt||targetAuthorization?.submitForReview===true){
          outcomes=[];
          for(const target of targets){
            try{const value=await executeTarget(target);outcomes.push({status:'fulfilled',value});}
            catch(reason){outcomes.push({status:'rejected',reason});break;}
          }
          while(outcomes.length<targets.length)outcomes.push({status:'rejected'});
        }else outcomes=await Promise.allSettled(targets.map(executeTarget));
        recordTargets({version:newVersion,build:String(newBuild??getCurrentBuildNumber()),checkedAt:Date.now(),targets:outcomes.map((r,i)=>({target:targets[i][0],state:r.status==='fulfilled'?'submitted':'failed',...(r.status==='fulfilled'?{result:r.value}:{})}))});
        const failure=outcomes.find(r=>r.status==='rejected');
        if(failure)throw failure.reason||new Error('One or more Store targets failed; preserve the uploaded build and target receipts');
      } else if (submitToTestFlight) {
        await submitBuildToTestFlight({version:newVersion,build:newBuild??getCurrentBuildNumber(),groupSelectors:testFlightGroupSelectors,submitBetaReview,internalOnly});
      } else if (submitForReview) {
        await submitAppStoreVersionForReview({version:newVersion,build:newBuild??getCurrentBuildNumber(),packageRelease:Boolean(packageReceipt),sourceReceipt:packageReceipt});
      } else if (agenticSubmit) {
        await maybeTriggerAgenticAppStoreSubmit({
          enabled: true,
          ipaPath,
          version: newVersion,
          build: newBuild ?? getCurrentBuildNumber(),
        });
      }
    } else {
      success(`Build complete! IPA location: ${ipaPath}`);
      log(`To upload later, run with --upload-only --output-dir ${quoteShellArg(path.dirname(ipaPath))}`);
    }

    // 4. Commit and push (unless upload-only)
    if (!uploadOnly && !submitOnly && !skipGit) {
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
  void main();
}

// Retention reuses the existing credentials and request parser, with GET only.
// Importing this module never runs main or acquires a native build lease.
function createReadOnlyAppStoreClient() {
  const config = resolveAppStoreConnectApiConfig();
  const token = createAppStoreConnectJwt(config);
  return { appId: config.appId, async get(route) {
    if (typeof route !== 'string' || !route.startsWith('/builds?')) throw Error('Fixed read-only App Store build query required');
    return ascRequest(token, route, { method: 'GET', signal: AbortSignal.timeout(20000) });
  }, async getAppIdentity() {
    if (typeof config.appId !== 'string' || !/^[0-9]{1,20}$/.test(config.appId)) throw Error('Fixed App Store app identity required');
    return ascRequest(token, '/apps/' + config.appId + '?fields[apps]=bundleId', { method: 'GET', signal: AbortSignal.timeout(20000) });
  } };
}

module.exports = {
  createReadOnlyAppStoreClient,
  // Operator CLI callers hold the same heavy lease and retain the ASC reservation.
  reserveFreshBuildNumber,
  main,
  bumpVersion,
  buildArchive,
  signImportedArchive,
  exportArchive,
  assertExportedIpaApnsEnvironment,
  assertNotificationKeychainAccess,
  resolveUnsignedArchiveIdentifierPrefix,
  uploadToAppStore,
  submitBuildToTestFlight,
  submitAppStoreVersionForReview,
  buildHeavyDeployLeaseInvocation,
  loadEnvFile,
  shouldCleanIosBuild,
  isRecoverableArchiveSigningFailure,
  resolveSubmitForReview,
  requestHeavyDeployLeaseRelease,
  findOrCreateAppStoreVersion,
  listCandidateBuilds,
  clearSupersededPendingReleases,
  deleteSupersededEditableAppStoreVersions,
  cancelSupersededReviewSubmissions,
  reconcilePendingAppStoreReleases,
};
