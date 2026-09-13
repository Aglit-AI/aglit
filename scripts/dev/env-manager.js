#!/usr/bin/env node
/**
 * Environment Manager Script
 *
 * Manages environment files and Google Cloud Secret Manager integration.
 *
 * Usage:
 *   node scripts/dev/env-manager.js load [dev|prod]     - Load .env files from shared + environment
 *   node scripts/dev/env-manager.js upload [dev|prod]   - Upload secrets to Google Cloud Secret Manager
 *   node scripts/dev/env-manager.js download [dev|prod] - Download secrets from Google Cloud Secret Manager
 *   node scripts/dev/env-manager.js check [dev|prod]    - Check local env vs Google Cloud secrets
 *   node scripts/dev/env-manager.js sync-wrangler       - Sync secrets to Cloudflare Workers via wrangler
 *   node scripts/dev/env-manager.js stripe-listen       - Start Stripe webhook forwarding for local dev
 *
 * Prerequisites:
 *   - Google Cloud SDK: brew install google-cloud-sdk
 *   - Authenticate: gcloud auth login
 *   - Set project: gcloud config set project YOUR_PROJECT_ID
 *   - Stripe CLI (for webhook forwarding): brew install stripe/stripe-cli/stripe
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHash } = require('crypto');
const { execSync, spawn, spawnSync } = require('child_process');
const { parseSelectedDownloadArgs, writeSelectedEnvFile, parseSelectedInstallArgs, installSelectedEnvFile } = require('./selected-env-download');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const ENV_SHARED = path.join(ROOT_DIR, '.env.shared');
const ENV_DEV = path.join(ROOT_DIR, '.env.development');
const ENV_PROD = path.join(ROOT_DIR, '.env.production');

// Google Cloud Secret Manager config
const GCP_PROJECT_ID = process.env.GCP_PROJECT_ID || 'peak-tide-473203-f4';

// gcloud binary path (check multiple locations)
function findGcloudBin() {
  const locations = [];

  // Common Windows install location (Cloud SDK).
  if (process.platform === 'win32') {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    locations.push(
      path.join(
        localAppData,
        'Google',
        'Cloud SDK',
        'google-cloud-sdk',
        'bin',
        'gcloud.cmd'
      )
    );
  }

  locations.push(
    path.join(os.homedir(), 'google-cloud-sdk/bin/gcloud'),
    '/opt/homebrew/share/google-cloud-sdk/bin/gcloud',
    '/usr/local/google-cloud-sdk/bin/gcloud',
  );

  for (const loc of locations) {
    if (fs.existsSync(loc)) return loc;
  }
  return 'gcloud'; // fallback to PATH
}
function quoteShellBin(bin) {
  if (!bin || typeof bin !== 'string') return bin;
  const trimmed = bin.trim();
  if (!trimmed) return trimmed;
  if (!trimmed.includes(' ')) return trimmed;
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) return trimmed;
  return `"${trimmed}"`;
}

const GCLOUD_BIN_RAW = findGcloudBin();
// This script uses execSync with command strings; Windows paths often contain spaces.
const GCLOUD_BIN = quoteShellBin(GCLOUD_BIN_RAW);
// CLOUDSDK_PYTHON is useful on macOS when gcloud is installed via Homebrew, but
// it breaks the Windows gcloud wrapper (which will try to execute that path).
const GCLOUD_ENV = { ...process.env };
const HOMEBREW_GCLOUD_PYTHON = '/opt/homebrew/opt/python@3.10/libexec/bin/python3';
if (process.platform === 'darwin' && fs.existsSync(HOMEBREW_GCLOUD_PYTHON)) {
  GCLOUD_ENV.CLOUDSDK_PYTHON = HOMEBREW_GCLOUD_PYTHON;
}
const SECRET_NAME_DEV = 'aglit-env-development';
const SECRET_NAME_PROD = 'aglit-env-production';
const SECRET_NAME_SHARED = process.env.GCP_SHARED_SECRET_NAME || 'aglit-env-shared';
const SKIP_SHARED_SYNC = process.env.AGLIT_ENV_SKIP_SHARED === '1';

// Mobile app local secrets (.env.local) are intentionally not committed.
// On Windows, we default to downloading them because Android builds commonly run there.
const MOBILE_ENV_LOCAL = path.join(ROOT_DIR, 'packages', 'mobile-app', '.env.local');
const MOBILE_ENV_LOCAL_SECRET_NAME_DEV =
  process.env.MOBILE_ENV_LOCAL_SECRET_NAME_DEV || 'aglit-mobile-env-local-development';
const MOBILE_ENV_LOCAL_SECRET_NAME_PROD =
  process.env.MOBILE_ENV_LOCAL_SECRET_NAME_PROD || 'aglit-mobile-env-local-production';

// Android upload keystore (binary). Kept out of rsync and git; fetch from Secret Manager when needed.
const ANDROID_RELEASE_KEYSTORE_PATH = path.join(
  ROOT_DIR,
  'packages',
  'mobile-app',
  'android',
  'app',
  'release.keystore'
);
const ANDROID_KEYSTORE_SECRET_NAME =
  process.env.ANDROID_KEYSTORE_SECRET_NAME || 'aglit-android-upload-keystore';

// Optional: store Google Play service account JSON as its own Secret Manager secret.
// This avoids embedding large/binary-ish JSON into the env bundle secret.
const GOOGLE_PLAY_KEY_SECRET_NAME_DEV =
  process.env.GOOGLE_PLAY_KEY_SECRET_NAME_DEV || 'aglit-google-play-service-account-key-development';
const GOOGLE_PLAY_KEY_SECRET_NAME_PROD =
  process.env.GOOGLE_PLAY_KEY_SECRET_NAME_PROD || 'aglit-google-play-service-account-key-production';
const SKIP_GOOGLE_PLAY_KEY_UPLOAD = process.env.AGLIT_SKIP_GOOGLE_PLAY_KEY_UPLOAD === '1';

const shouldDownloadMobileLocal = () => {
  const raw = process.env.AGLIT_ENV_DOWNLOAD_MOBILE_LOCAL;
  if (raw === '1') return true;
  if (raw === '0') return false;
  return process.platform === 'win32';
};

const shouldDownloadAndroidKeystore = () => {
  const raw = process.env.AGLIT_ENV_DOWNLOAD_ANDROID_KEYSTORE;
  if (raw === '1') return true;
  if (raw === '0') return false;
  return process.platform === 'win32';
};

const shouldUploadMobileLocal = () => {
  const raw = process.env.AGLIT_ENV_UPLOAD_MOBILE_LOCAL;
  return raw === '1';
};

const shouldUploadAndroidKeystore = () => {
  const raw = process.env.AGLIT_ENV_UPLOAD_ANDROID_KEYSTORE;
  return raw === '1';
};

// Stripe webhook forwarding config
const STRIPE_WEBHOOK_ENDPOINT = 'http://localhost:8787/api/webhooks/stripe';

/**
 * Parse a .env file into an object
 */
function parseEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    console.warn(`⚠️  File not found: ${filePath}`);
    return {};
  }

  const content = fs.readFileSync(filePath, 'utf8');
  const env = {};

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    // Skip comments and empty lines
    if (!trimmed || trimmed.startsWith('#')) continue;

    const match = trimmed.match(/^([^=]+)=(.*)$/);
    if (match) {
      const key = match[1].trim();
      let value = match[2].trim();
      // Remove surrounding quotes if present
      if ((value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      env[key] = value;
    }
  }

  return env;
}

function resolvePathCandidates(pathRaw) {
  if (!pathRaw || typeof pathRaw !== 'string') return [];
  const trimmed = pathRaw.trim();
  if (!trimmed) return [];

  // Absolute path: trust it.
  if (path.isAbsolute(trimmed)) return [trimmed];

  // Relative: prefer mobile-app dir first (docs recommend placing the key there),
  // then fall back to repo root.
  const mobileRoot = path.join(ROOT_DIR, 'packages', 'mobile-app');
  return [path.resolve(mobileRoot, trimmed), path.resolve(ROOT_DIR, trimmed)];
}

function resolveGooglePlayServiceAccountKeyPath({ envFileEnv }) {
  // 1) From the env bundle (.env.development/.env.production) if present
  const fromRootEnv = envFileEnv?.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH;
  for (const candidate of resolvePathCandidates(fromRootEnv)) {
    if (fs.existsSync(candidate)) return candidate;
  }

  // 2) From packages/mobile-app/.env.local if present (common local-only setup)
  const mobileEnvLocal = path.join(ROOT_DIR, 'packages', 'mobile-app', '.env.local');
  if (fs.existsSync(mobileEnvLocal)) {
    const mobileLocalEnv = parseEnvFile(mobileEnvLocal);
    const fromMobileLocal = mobileLocalEnv?.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH;
    for (const candidate of resolvePathCandidates(fromMobileLocal)) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  // 3) Conventional default location
  const conventional = path.join(ROOT_DIR, 'packages', 'mobile-app', 'google-play-key.json');
  if (fs.existsSync(conventional)) return conventional;

  return null;
}

function uploadFileToGcpSecret({ filePath, secretName, label }) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }

  console.log(`☁️  Uploading ${label} to Google Cloud Secret Manager...`);
  console.log(`   Project: ${GCP_PROJECT_ID}`);
  console.log(`   Secret: ${secretName}`);
  console.log(`   File: ${filePath}`);

  ensureSecretExists(secretName);
  execSync(
    `${GCLOUD_BIN} secrets versions add ${secretName} --project=${GCP_PROJECT_ID} --data-file="${filePath}"`,
    { stdio: 'inherit', env: GCLOUD_ENV }
  );
  console.log(`✅ Uploaded ${label} to ${secretName}`);
}

function ensureSecretExists(secretName) {
  try {
    execSync(`${GCLOUD_BIN} secrets describe ${secretName} --project=${GCP_PROJECT_ID}`, {
      stdio: 'pipe',
      env: GCLOUD_ENV,
    });
  } catch {
    console.log(`   Creating new secret...`);
    execSync(
      `${GCLOUD_BIN} secrets create ${secretName} --project=${GCP_PROJECT_ID} --replication-policy=automatic`,
      { stdio: 'inherit', env: GCLOUD_ENV }
    );
  }
}

function secretExists(secretName) {
  try {
    execSync(`${GCLOUD_BIN} secrets describe ${secretName} --project=${GCP_PROJECT_ID}`, {
      stdio: 'ignore',
      env: GCLOUD_ENV,
    });
    return true;
  } catch {
    return false;
  }
}

function shouldSyncShared() {
  return !SKIP_SHARED_SYNC;
}

function envObjectsEqual(a, b) {
  const aKeys = Object.keys(a).sort();
  const bKeys = Object.keys(b).sort();

  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i += 1) {
    const key = aKeys[i];
    if (key !== bKeys[i]) return false;
    if (a[key] !== b[key]) return false;
  }

  return true;
}

function stableStringifyEnv(envObj) {
  const sorted = {};
  for (const key of Object.keys(envObj).sort()) {
    sorted[key] = envObj[key];
  }
  return JSON.stringify(sorted);
}

function hashEnvObject(envObj) {
  return createHash('sha256').update(stableStringifyEnv(envObj)).digest('hex');
}

function syncStatePathForEnvFile(envFile) {
  return path.join(path.dirname(envFile), `${path.basename(envFile)}.sync.json`);
}

function readSyncState(envFile) {
  const statePath = syncStatePathForEnvFile(envFile);
  if (!fs.existsSync(statePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeSyncState(envFile, state) {
  const statePath = syncStatePathForEnvFile(envFile);
  try {
    fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  } catch {
    // Non-fatal: sync state is only used for safer downloads.
  }
}

function listEnvDiffKeys(localEnv, remoteEnv) {
  const allKeys = new Set([...Object.keys(remoteEnv), ...Object.keys(localEnv)]);
  const missingLocal = [];
  const missingRemote = [];
  const mismatched = [];

  for (const key of allKeys) {
    const hasLocal = Object.prototype.hasOwnProperty.call(localEnv, key);
    const hasRemote = Object.prototype.hasOwnProperty.call(remoteEnv, key);
    if (hasRemote && !hasLocal) {
      missingLocal.push(key);
      continue;
    }
    if (hasLocal && !hasRemote) {
      missingRemote.push(key);
      continue;
    }
    if (hasLocal && hasRemote && localEnv[key] !== remoteEnv[key]) {
      mismatched.push(key);
    }
  }

  missingLocal.sort();
  missingRemote.sort();
  mismatched.sort();
  return { missingLocal, missingRemote, mismatched };
}

function getLatestSecretCreateTime(secretName) {
  try {
    const out = execSync(
      `${GCLOUD_BIN} secrets versions list ${secretName} --project=${GCP_PROJECT_ID} --limit=1 --sort-by=~createTime --format="value(createTime)"`,
      { encoding: 'utf8', env: GCLOUD_ENV }
    ).trim();
    return out || null;
  } catch {
    return null;
  }
}

function hashBuffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function promptBinaryConflictSync({ filePath, label, secretName }) {
  console.log(`\n❌ ${label} conflict detected.`);
  console.log(`   Local file: ${filePath}`);
  console.log(`   Remote secret: ${secretName}`);
  console.log('\nChoose how to resolve:');
  console.log('  [R] Replace local file with GCP (download)');
  console.log('  [K] Keep local file (do nothing)');
  console.log('  [U] Upload local file to GCP (creates a new secret version)');
  console.log('  [Q] Quit with error');
  process.stdout.write('Selection (R/K/U/Q): ');
  const buf = Buffer.alloc(256);
  let bytes = 0;
  try {
    bytes = fs.readSync(0, buf, 0, buf.length, null);
  } catch {
    bytes = 0;
  }
  const choice = buf.toString('utf8', 0, bytes).trim().toUpperCase();
  return choice || 'Q';
}

function downloadBinaryFileFromGcp({
  filePath,
  secretName,
  label,
  allowMissing = false,
  mode = 0o600,
}) {
  console.log(`☁️  Downloading ${label} from Google Cloud Secret Manager...`);
  console.log(`   Project: ${GCP_PROJECT_ID}`);
  console.log(`   Secret: ${secretName}`);

  try {
    if (!secretExists(secretName)) {
      if (allowMissing) {
        console.warn(`⚠️  Secret missing: ${secretName} (skipping)`);
        return;
      }
      throw new Error(`Secret not found: ${secretName}`);
    }

    // IMPORTANT: Do not stream binary secrets over stdout.
    // On Windows, gcloud/Python can crash on console encoding when emitting arbitrary bytes.
    // Use --out-file and then read the file as bytes.
    const tmpOut = path.join(
      os.tmpdir(),
      `gcp-secret-${secretName.replace(/[^a-z0-9._-]+/gi, '-')}-${Date.now()}.bin`
    );

    const gcloudArgs = [
      'secrets',
      'versions',
      'access',
      'latest',
      `--secret=${secretName}`,
      `--project=${GCP_PROJECT_ID}`,
      `--out-file=${tmpOut}`,
    ];

    let result;
    if (process.platform === 'win32') {
      // Running the Cloud SDK .cmd wrapper via cmd.exe is surprisingly brittle when the SDK
      // lives under "Cloud SDK" (spaces). PowerShell can execute the SDK's gcloud.ps1
      // wrapper reliably and we can still capture stdout/stderr.
      const gcloudPs1 = GCLOUD_BIN_RAW.endsWith('.cmd')
        ? GCLOUD_BIN_RAW.replace(/\.cmd$/i, '.ps1')
        : GCLOUD_BIN_RAW;
      const psArgs = [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        gcloudPs1,
        ...gcloudArgs,
      ];
      result = spawnSync('powershell.exe', psArgs, {
        env: GCLOUD_ENV,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      });
    } else {
      result = spawnSync(GCLOUD_BIN_RAW, gcloudArgs, {
        env: GCLOUD_ENV,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      });
    }
    if (result.error) {
      throw new Error(
        `gcloud spawn failed: ${result.error?.message || String(result.error)}`
      );
    }
    if (result.status !== 0) {
      const stderr = (result.stderr || Buffer.from('')).toString('utf8').trim();
      const signal = result.signal ? ` signal=${result.signal}` : '';
      throw new Error(
        `gcloud failed (exit ${String(result.status)}${signal}): ${stderr || '(no stderr)'}`
      );
    }
    const remoteBytes = fs.readFileSync(tmpOut);
    try {
      fs.unlinkSync(tmpOut);
    } catch {
      // ignore
    }
    const remoteHash = hashBuffer(remoteBytes);

    const localExists = fs.existsSync(filePath);
    const localHash = localExists ? hashBuffer(fs.readFileSync(filePath)) : null;

    if (localHash && localHash === remoteHash) {
      console.log(`✅ ${path.basename(filePath)} is already up to date; skipping rewrite`);
      writeSyncState(filePath, {
        secretName,
        label,
        remoteHash,
        localHash,
        lastSyncAt: new Date().toISOString(),
      });
      return;
    }

    const syncState = readSyncState(filePath);
    const hasSyncState = Boolean(syncState && syncState.remoteHash && syncState.localHash);

    const localMtimeMs = localExists ? fs.statSync(filePath).mtimeMs : null;
    const remoteCreateTime = getLatestSecretCreateTime(secretName);
    const remoteCreateMs = remoteCreateTime ? Date.parse(remoteCreateTime) : null;

    const isTtyInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

    let canOverwrite = false;
    if (!localExists) {
      canOverwrite = true;
    } else if (hasSyncState) {
      const localChangedSinceSync = syncState.localHash !== localHash;
      const remoteChangedSinceSync = syncState.remoteHash !== remoteHash;
      if (!localChangedSinceSync && remoteChangedSinceSync) {
        canOverwrite = true;
      } else {
        canOverwrite = false;
      }
    } else if (remoteCreateMs && localMtimeMs) {
      canOverwrite = remoteCreateMs > localMtimeMs;
    }

    if (process.env.AGLIT_ENV_DOWNLOAD_FORCE === '1') {
      canOverwrite = true;
    }

    if (!canOverwrite) {
      const messageLines = [
        `❌ Refusing to overwrite ${filePath} because it differs from GCP and appears locally modified.`,
        `   Resolve by choosing one:`,
        `   1) Keep local: do nothing`,
        `   2) Upload local to GCP: AGLIT_ENV_UPLOAD_ANDROID_KEYSTORE=1 node scripts/dev/env-manager.js upload ${label === 'production' ? 'prod' : 'dev'}`,
        `   3) Force download (overwrite local): AGLIT_ENV_DOWNLOAD_FORCE=1 node scripts/dev/env-manager.js download ${label === 'production' ? 'prod' : 'dev'}`,
      ];

      if (isTtyInteractive && process.env.AGLIT_ENV_DOWNLOAD_NONINTERACTIVE !== '1') {
        const choice = promptBinaryConflictSync({ filePath, label, secretName });
        if (choice === 'R') {
          canOverwrite = true;
        } else if (choice === 'U') {
          uploadFileToGcpSecret({ filePath, secretName, label });
          return;
        } else if (choice === 'K') {
          console.log('✅ Kept local file; no changes made.');
          return;
        } else {
          console.error(messageLines.join('\n'));
          process.exit(1);
        }
      }

      if (!canOverwrite) {
        console.error(messageLines.join('\n'));
        process.exit(1);
      }
    }

    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp-${Date.now()}`;
    fs.writeFileSync(tmpPath, remoteBytes, { mode });
    fs.renameSync(tmpPath, filePath);

    writeSyncState(filePath, {
      secretName,
      label,
      remoteHash,
      localHash: remoteHash,
      lastSyncAt: new Date().toISOString(),
      remoteCreateTime: remoteCreateTime || undefined,
    });

    console.log(`✅ Downloaded ${label} to ${filePath}`);
  } catch (error) {
    if (allowMissing) {
      console.warn(`⚠️  Failed to download ${label}: ${error.message}`);
      return;
    }
    console.error(`❌ Failed to download ${label}: ${error.message}`);
    process.exit(1);
  }
}

function promptDownloadConflictSync({ envFile, label, secretName, diff }) {
  // Never print secret values. Only show key names that differ.
  const summarize = (arr) => {
    if (!arr.length) return '(none)';
    const max = 20;
    if (arr.length <= max) return arr.join(', ');
    return `${arr.slice(0, max).join(', ')} (+${arr.length - max} more)`;
  };

  console.log(`\n❌ ${label} env conflict detected.`);
  console.log(`   Local file: ${envFile}`);
  console.log(`   Remote secret: ${secretName}`);
  console.log(`   - Missing locally: ${summarize(diff.missingLocal)}`);
  console.log(`   - Missing in GCP: ${summarize(diff.missingRemote)}`);
  console.log(`   - Mismatched: ${summarize(diff.mismatched)}`);
  console.log('\nChoose how to resolve:');
  console.log('  [R] Replace local file with GCP (download)');
  console.log('  [K] Keep local file (do nothing)');
  console.log('  [U] Upload local file to GCP (creates a new secret version)');
  console.log('  [Q] Quit with error');
  process.stdout.write('Selection (R/K/U/Q): ');
  const buf = Buffer.alloc(256);
  let bytes = 0;
  try {
    bytes = fs.readSync(0, buf, 0, buf.length, null);
  } catch {
    bytes = 0;
  }
  const choice = buf.toString('utf8', 0, bytes).trim().toUpperCase();
  return choice || 'Q';
}

function uploadEnvFileToGcp({ envFile, secretName, label, allowEmpty = false }) {
  const secrets = parseEnvFile(envFile);
  if (Object.keys(secrets).length === 0) {
    const message = `No secrets found in ${envFile}`;
    if (allowEmpty) {
      console.warn(`⚠️  ${message} - skipping ${label} upload`);
      return;
    }
    console.error(`❌ ${message}`);
    process.exit(1);
  }

  console.log(`☁️  Uploading ${label} secrets to Google Cloud Secret Manager...`);
  console.log(`   Project: ${GCP_PROJECT_ID}`);
  console.log(`   Secret: ${secretName}`);

  const secretData = JSON.stringify(secrets, null, 2);
  ensureSecretExists(secretName);

  const safeLabel = String(label || 'env')
    .replace(/[^a-z0-9._-]+/gi, '-') // keep filename-friendly chars only
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  const tempFile = path.join(os.tmpdir(), `secret-${safeLabel}-${Date.now()}.json`);
  fs.writeFileSync(tempFile, secretData);
  try {
    execSync(
      `${GCLOUD_BIN} secrets versions add ${secretName} --project=${GCP_PROJECT_ID} --data-file="${tempFile}"`,
      { stdio: 'inherit', env: GCLOUD_ENV }
    );
  } finally {
    fs.unlinkSync(tempFile);
  }

  console.log(`✅ Uploaded ${Object.keys(secrets).length} secrets to ${secretName}`);
}

function downloadEnvFileFromGcp({ envFile, secretName, label, allowMissing = false, selectedDownload }) {
  console.log(`☁️  Downloading ${label} secrets from Google Cloud Secret Manager...`);
  console.log(`   Project: ${GCP_PROJECT_ID}`);
  console.log(`   Secret: ${secretName}`);

  try {
    const secretData = execSync(
      `${GCLOUD_BIN} secrets versions access latest --secret=${secretName} --project=${GCP_PROJECT_ID}`,
      { encoding: 'utf8', env: GCLOUD_ENV }
    );

    const remoteSecrets = JSON.parse(secretData);
    if (selectedDownload) {
      writeSelectedEnvFile(selectedDownload, remoteSecrets);
      console.log(`✅ Downloaded ${selectedDownload.selectedKeys.length} selected settings to ${selectedDownload.outputPath}`);
      return;
    }
    const remoteHash = hashEnvObject(remoteSecrets);
    const localSecrets = parseEnvFile(envFile);
    const localHash = hashEnvObject(localSecrets);

    if (envObjectsEqual(localSecrets, remoteSecrets)) {
      console.log(`✅ ${path.basename(envFile)} is already up to date; skipping rewrite`);
      writeSyncState(envFile, {
        secretName,
        label,
        remoteHash,
        localHash,
        lastSyncAt: new Date().toISOString(),
      });
      return;
    }

    const syncState = readSyncState(envFile);
    const hasSyncState = Boolean(syncState && syncState.remoteHash && syncState.localHash);

    const localExists = fs.existsSync(envFile);
    const localMtimeMs = localExists ? fs.statSync(envFile).mtimeMs : null;
    const remoteCreateTime = getLatestSecretCreateTime(secretName);
    const remoteCreateMs = remoteCreateTime ? Date.parse(remoteCreateTime) : null;

    const diff = listEnvDiffKeys(localSecrets, remoteSecrets);

    // Safety policy:
    // - Never overwrite if local file appears to have been edited since last sync (or is newer than remote).
    // - On conflict, prompt in TTY; otherwise exit with instructions.
    const isTtyInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

    let canOverwrite = false;
    if (!localExists || Object.keys(localSecrets).length === 0) {
      canOverwrite = true;
    } else if (hasSyncState) {
      const localChangedSinceSync = syncState.localHash !== localHash;
      const remoteChangedSinceSync = syncState.remoteHash !== remoteHash;

      if (!localChangedSinceSync && remoteChangedSinceSync) {
        // Local matches last synced state; remote advanced. Safe to overwrite.
        canOverwrite = true;
      } else if (!localChangedSinceSync && !remoteChangedSinceSync) {
        // State says both unchanged, but content differs => inconsistent state; treat as conflict.
        canOverwrite = false;
      } else {
        // Local changed (with or without remote change) => conflict.
        canOverwrite = false;
      }
    } else if (remoteCreateMs && localMtimeMs) {
      // Heuristic when no prior sync state exists.
      // Only overwrite if remote secret version is newer than local file modification time.
      canOverwrite = remoteCreateMs > localMtimeMs;
    }

    if (process.env.AGLIT_ENV_DOWNLOAD_FORCE === '1') {
      canOverwrite = true;
    }

    if (!canOverwrite) {
      const messageLines = [
        `❌ Refusing to overwrite ${envFile} because it differs from GCP and appears locally modified.`,
        `   This avoids losing local changes during dev startup.`,
        `   - Missing locally: ${diff.missingLocal.join(', ') || '(none)'}`,
        `   - Missing in GCP: ${diff.missingRemote.join(', ') || '(none)'}`,
        `   - Mismatched: ${diff.mismatched.join(', ') || '(none)'}`,
        `   Resolve by choosing one:`,
        `   1) Keep local: do nothing (recommended if you just rotated locally)`,
        `   2) Upload local to GCP: node scripts/dev/env-manager.js upload ${label === 'production' ? 'prod' : 'dev'}`,
        `   3) Force download (overwrite local): AGLIT_ENV_DOWNLOAD_FORCE=1 node scripts/dev/env-manager.js download ${label === 'production' ? 'prod' : 'dev'}`,
      ];

      if (isTtyInteractive && process.env.AGLIT_ENV_DOWNLOAD_NONINTERACTIVE !== '1') {
        const choice = promptDownloadConflictSync({ envFile, label, secretName, diff });
        if (choice === 'R') {
          canOverwrite = true;
        } else if (choice === 'U') {
          uploadEnvFileToGcp({ envFile, secretName, label });
          return;
        } else if (choice === 'K') {
          console.log('✅ Kept local file; no changes made.');
          return;
        } else {
          console.error(messageLines.join('\n'));
          process.exit(1);
        }
      }

      if (!canOverwrite) {
        console.error(messageLines.join('\n'));
        process.exit(1);
      }
    }

    const header = `# ==============================================================================
# ${label} Environment Variables
# ------------------------------------------------------------------------------
# Downloaded from Google Cloud Secret Manager: ${secretName}
# Last updated: ${new Date().toISOString()}
# ==============================================================================`;

    writeEnvFile(envFile, remoteSecrets, header);
    writeSyncState(envFile, {
      secretName,
      label,
      remoteHash,
      localHash: remoteHash,
      lastSyncAt: new Date().toISOString(),
      remoteCreateTime: remoteCreateTime || undefined,
    });
    console.log(
      `✅ Downloaded ${Object.keys(remoteSecrets).length} secrets to ${path.basename(envFile)}`
    );
  } catch (error) {
    if (selectedDownload) {
      console.error('❌ Scoped download failed; verify authentication, selected keys, and an unused output path. No credential values were logged.');
      process.exit(1);
    }
    if (allowMissing) {
      console.warn(`⚠️  Failed to download ${label} secrets: ${error.message}`);
      return;
    }
    console.error(`❌ Failed to download secrets: ${error.message}`);
    process.exit(1);
  }
}

function checkEnvFileSync({ envFile, secretName, label, allowMissing = false, downloadHint }) {
  try {
    execSync(`${GCLOUD_BIN} secrets describe ${secretName} --project=${GCP_PROJECT_ID}`, {
      stdio: 'ignore',
      env: GCLOUD_ENV,
    });

    const secretData = execSync(
      `${GCLOUD_BIN} secrets versions access latest --secret=${secretName} --project=${GCP_PROJECT_ID}`,
      { encoding: 'utf8', env: GCLOUD_ENV }
    );

    const remoteEnv = JSON.parse(secretData);
    const localEnv = parseEnvFile(envFile);

    const allKeys = new Set([...Object.keys(remoteEnv), ...Object.keys(localEnv)]);
    const missingLocal = [];
    const missingRemote = [];
    const mismatched = [];

    for (const key of allKeys) {
      const hasLocal = Object.prototype.hasOwnProperty.call(localEnv, key);
      const hasRemote = Object.prototype.hasOwnProperty.call(remoteEnv, key);

      if (hasRemote && !hasLocal) {
        missingLocal.push(key);
        continue;
      }
      if (hasLocal && !hasRemote) {
        missingRemote.push(key);
        continue;
      }
      if (hasLocal && hasRemote && localEnv[key] !== remoteEnv[key]) {
        mismatched.push(key);
      }
    }

    if (!missingLocal.length && !missingRemote.length && !mismatched.length) {
      console.log(`✅ ${label} env matches Google Cloud secrets`);
      return;
    }

    console.warn(`⚠️  ${label} env differs from Google Cloud secrets:`);
    if (missingLocal.length) {
      console.warn(`   - Missing locally: ${missingLocal.join(', ')}`);
    }
    if (missingRemote.length) {
      console.warn(`   - Missing in GCP: ${missingRemote.join(', ')}`);
    }
    if (mismatched.length) {
      console.warn(`   - Mismatched values: ${mismatched.join(', ')}`);
    }

    const hint = downloadHint || label;
    console.warn(`   Run "node scripts/dev/env-manager.js download ${hint}" or upload to resync.`);
  } catch (error) {
    if (allowMissing) {
      console.warn(`⚠️  Unable to check ${label} secrets (${error.message || error}).`);
      return;
    }
    console.warn(`⚠️  Unable to check secrets (${error.message || error}).`);
  }
}

/**
 * Write an object to a .env file
 */
function writeEnvFile(filePath, env, header = '') {
  const lines = header ? [header, ''] : [];

  for (const [key, value] of Object.entries(env)) {
    // Quote values that contain spaces or special characters
    const needsQuotes = /[\s#$]/.test(value);
    lines.push(`${key}=${needsQuotes ? `"${value}"` : value}`);
  }

  fs.writeFileSync(filePath, lines.join('\n') + '\n');
  console.log(`✅ Written: ${filePath}`);
}

/**
 * Load environment from shared + environment-specific file
 */
function loadEnv(environment) {
  console.log(`📂 Loading ${environment} environment...`);

  const shared = parseEnvFile(ENV_SHARED);
  const envFile = environment === 'prod' ? ENV_PROD : ENV_DEV;
  const specific = parseEnvFile(envFile);

  // Merge: specific overrides shared
  const merged = { ...shared, ...specific };

  console.log(`   Loaded ${Object.keys(shared).length} vars from .env.shared`);
  console.log(`   Loaded ${Object.keys(specific).length} vars from ${path.basename(envFile)}`);
  console.log(`   Total: ${Object.keys(merged).length} environment variables`);

  return merged;
}

/**
 * Upload secrets to Google Cloud Secret Manager
 */
function uploadToGcp(environment) {
  const secretName = environment === 'prod' ? SECRET_NAME_PROD : SECRET_NAME_DEV;
  const envFile = environment === 'prod' ? ENV_PROD : ENV_DEV;
  const mobileLocalSecretName =
    environment === 'prod' ? MOBILE_ENV_LOCAL_SECRET_NAME_PROD : MOBILE_ENV_LOCAL_SECRET_NAME_DEV;

  if (shouldSyncShared()) {
    uploadEnvFileToGcp({
      envFile: ENV_SHARED,
      secretName: SECRET_NAME_SHARED,
      label: 'shared',
      allowEmpty: true,
    });
  }

  uploadEnvFileToGcp({ envFile, secretName, label: environment });

  // Optionally upload packages/mobile-app/.env.local (contains Android keystore creds, etc.)
  // Upload is intentionally opt-in to avoid accidentally overwriting mobile secrets.
  // Exception: if the secret doesn't exist yet and the local file exists, upload once to bootstrap.
  try {
    const mobileSecretMissing = !secretExists(mobileLocalSecretName);
    if (shouldUploadMobileLocal() || mobileSecretMissing) {
      if (fs.existsSync(MOBILE_ENV_LOCAL)) {
        uploadEnvFileToGcp({
          envFile: MOBILE_ENV_LOCAL,
          secretName: mobileLocalSecretName,
          label: `${environment} mobile .env.local`,
          allowEmpty: true,
        });
      } else if (mobileSecretMissing) {
        console.log('⏭️  Skipping mobile .env.local upload (local file not found)');
      }
    }
  } catch (err) {
    console.log(`⚠️  Mobile .env.local upload failed (non-blocking): ${err?.message || String(err)}`);
  }

  // Optionally upload Android upload keystore (binary).
  // Upload is intentionally opt-in, except for first-time bootstrap if the secret doesn't exist.
  try {
    const keystoreSecretMissing = !secretExists(ANDROID_KEYSTORE_SECRET_NAME);
    if (shouldUploadAndroidKeystore() || keystoreSecretMissing) {
      if (fs.existsSync(ANDROID_RELEASE_KEYSTORE_PATH)) {
        uploadFileToGcpSecret({
          filePath: ANDROID_RELEASE_KEYSTORE_PATH,
          secretName: ANDROID_KEYSTORE_SECRET_NAME,
          label: 'Android upload keystore',
        });
      } else if (keystoreSecretMissing) {
        console.log('⏭️  Skipping Android keystore upload (local file not found)');
      }
    }
  } catch (err) {
    console.log(`⚠️  Android keystore upload failed (non-blocking): ${err?.message || String(err)}`);
  }

  if (SKIP_GOOGLE_PLAY_KEY_UPLOAD) {
    console.log('ℹ️  Skipping Google Play key upload (AGLIT_SKIP_GOOGLE_PLAY_KEY_UPLOAD=1)');
    return;
  }

  // Also upload the Google Play service account JSON if available locally.
  // Non-fatal: we don’t want commits to fail if the key isn’t present on a dev machine.
  try {
    const envFileEnv = parseEnvFile(envFile);
    const keyPath = resolveGooglePlayServiceAccountKeyPath({ envFileEnv });
    if (!keyPath) {
      console.log('⏭️  Skipping Google Play key upload (no key file found locally)');
      return;
    }

    const playSecretName =
      environment === 'prod' ? GOOGLE_PLAY_KEY_SECRET_NAME_PROD : GOOGLE_PLAY_KEY_SECRET_NAME_DEV;
    uploadFileToGcpSecret({
      filePath: keyPath,
      secretName: playSecretName,
      label: `${environment} Google Play service account key`,
    });
  } catch (err) {
    console.log(
      `⚠️  Google Play key upload failed (non-blocking): ${err?.message || String(err)}`
    );
  }
}

/**
 * Download secrets from Google Cloud Secret Manager
 */
function downloadFromGcp(environment, selectedDownload) {
  const secretName = environment === 'prod' ? SECRET_NAME_PROD : SECRET_NAME_DEV;
  const envFile = environment === 'prod' ? ENV_PROD : ENV_DEV;
  if (selectedDownload) {
    return downloadEnvFileFromGcp({ envFile, secretName, label: environment, selectedDownload });
  }
  const mobileLocalSecretName =
    environment === 'prod' ? MOBILE_ENV_LOCAL_SECRET_NAME_PROD : MOBILE_ENV_LOCAL_SECRET_NAME_DEV;

  if (shouldSyncShared()) {
    downloadEnvFileFromGcp({
      envFile: ENV_SHARED,
      secretName: SECRET_NAME_SHARED,
      label: 'shared',
      allowMissing: true,
    });
  }

  downloadEnvFileFromGcp({ envFile, secretName, label: environment });

  if (shouldDownloadMobileLocal()) {
    downloadEnvFileFromGcp({
      envFile: MOBILE_ENV_LOCAL,
      secretName: mobileLocalSecretName,
      label: `${environment} mobile .env.local`,
      allowMissing: true,
    });
  }

  if (shouldDownloadAndroidKeystore()) {
    downloadBinaryFileFromGcp({
      filePath: ANDROID_RELEASE_KEYSTORE_PATH,
      secretName: ANDROID_KEYSTORE_SECRET_NAME,
      label: 'Android upload keystore',
      allowMissing: true,
    });
  }
}

/**
 * Check local env file against Google Cloud Secret Manager
 */
function checkEnvSync(environment) {
  const secretName = environment === 'prod' ? SECRET_NAME_PROD : SECRET_NAME_DEV;
  const envFile = environment === 'prod' ? ENV_PROD : ENV_DEV;

  console.log(`🔍 Checking ${environment} env sync with Google Cloud Secret Manager...`);
  console.log(`   Project: ${GCP_PROJECT_ID}`);
  console.log(`   Secret: ${secretName}`);

  try {
    execSync(`${GCLOUD_BIN} --version`, { stdio: 'ignore', env: GCLOUD_ENV });
  } catch {
    console.warn('⚠️  gcloud CLI not found; install Google Cloud SDK to enable env sync checks.');
    console.warn('   brew install google-cloud-sdk');
    return;
  }

  try {
    const activeAccount = execSync(
      `${GCLOUD_BIN} auth list --filter=status:ACTIVE --format="value(account)"`,
      { encoding: 'utf8', env: GCLOUD_ENV }
    ).trim();

    if (!activeAccount) {
      console.warn('⚠️  No active gcloud account found. Run: gcloud auth login');
      return;
    }

    if (shouldSyncShared()) {
      checkEnvFileSync({
        envFile: ENV_SHARED,
        secretName: SECRET_NAME_SHARED,
        label: 'shared',
        allowMissing: true,
        downloadHint: environment,
      });
    }

    checkEnvFileSync({ envFile, secretName, label: environment });
  } catch (error) {
    console.warn(`⚠️  Unable to check secrets (${error.message || error}).`);
  }
}

/**
 * Sync secrets to Cloudflare Workers via wrangler
 */
function syncWrangler(environment) {
  const envFile = environment === 'prod' ? ENV_PROD : ENV_DEV;

  console.log(`☁️  Syncing secrets to Cloudflare Workers...`);

  const secrets = parseEnvFile(envFile);

  // These are the secrets that need to be synced to Cloudflare
  const wranglerSecrets = [
    'GOOGLE_CLIENT_SECRET',
    'GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON',
    'GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_CLIENT_EMAIL',
    'GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_PRIVATE_KEY',
    'GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL',
    'GOOGLE_GMAIL_SEND_FROM_EMAIL',
    'STRIPE_SECRET_KEY',
    'STRIPE_WEBHOOK_SECRET',
    'APPLE_PRIVATE_KEY',
    'APNS_KEY',
    'CLOUDFLARE_TUNNEL_MANAGEMENT_API_TOKEN',
  ];

  const publicApiDir = path.join(ROOT_DIR, 'packages', 'public-api');
  const wranglerTomlPath = path.join(publicApiDir, 'wrangler.toml');

  // Wrangler only supports `--env <name>` if wrangler.toml contains a matching `[env.<name>]` section.
  // This repo currently deploys workers without `--env production`, so syncing secrets with
  // `--env production` would write to an environment that the deployed worker never reads.
  let envFlagArgs = [];
  if (environment === 'prod') {
    const envName = 'production';
    let hasEnvSection = false;
    try {
      if (fs.existsSync(wranglerTomlPath)) {
        const toml = fs.readFileSync(wranglerTomlPath, 'utf8');
        hasEnvSection = toml.includes(`[env.${envName}]`);
      }
    } catch {
      // Ignore; default to syncing secrets for the default environment.
      hasEnvSection = false;
    }

    if (hasEnvSection) {
      envFlagArgs = ['--env', envName];
    } else {
      console.log(
        `   ℹ️  No [env.${envName}] in wrangler.toml; syncing secrets for the default worker environment`
      );
    }
  }

  for (const secretKey of wranglerSecrets) {
    if (secrets[secretKey]) {
      console.log(`   Setting ${secretKey}...`);
      try {
        // Avoid shell interpolation by passing the secret via stdin.
        const result = spawnSync(
          'npx',
          ['wrangler', '--config', 'wrangler.toml', 'secret', 'put', secretKey, ...envFlagArgs],
          {
            cwd: publicApiDir,
            input: String(secrets[secretKey]),
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe'],
          }
        );
        if (result.status !== 0) {
          throw new Error((result.stderr || '').trim() || `wrangler exited with code ${result.status}`);
        }
        console.log(`   ✅ ${secretKey} set`);
      } catch (error) {
        console.warn(`   ⚠️  Failed to set ${secretKey}: ${error.message}`);
      }
    } else {
      console.log(`   ⏭️  Skipping ${secretKey} (not in env file)`);
    }
  }

  console.log(`✅ Wrangler secrets sync complete`);
}

/**
 * Start Stripe webhook forwarding for local development
 */
function startStripeListener() {
  console.log(`💳 Starting Stripe webhook forwarding...`);
  console.log(`   Endpoint: ${STRIPE_WEBHOOK_ENDPOINT}`);
  console.log(`   Press Ctrl+C to stop\n`);

  const stripe = spawn('stripe', ['listen', '--forward-to', STRIPE_WEBHOOK_ENDPOINT], {
    stdio: 'inherit',
  });

  stripe.on('error', (error) => {
    if (error.code === 'ENOENT') {
      console.error(`❌ Stripe CLI not found. Install it with: brew install stripe/stripe-cli/stripe`);
    } else {
      console.error(`❌ Failed to start Stripe listener: ${error.message}`);
    }
    process.exit(1);
  });

  stripe.on('close', (code) => {
    console.log(`\n💳 Stripe listener stopped (code ${code})`);
  });
}

/**
 * Show usage information
 */
function showUsage() {
  console.log(`
Environment Manager Script

Usage:
  node scripts/dev/env-manager.js <command> [environment]

Commands:
  load <dev|prod>       Load and display merged environment variables
  upload <dev|prod>     Upload secrets to Google Cloud Secret Manager
  download <dev|prod>   Download secrets from Google Cloud Secret Manager
  export-selected <dev|prod> --keys KEY[,KEY] --output NEW_FILE
                       Export only selected existing local settings to a private dotenv file
  install-selected <dev|prod> --keys KEY[,KEY] --input FILE
                       Merge selected dotenv settings, preserving unrelated local settings
  check <dev|prod>      Check local env vs Google Cloud secrets
  sync-wrangler <dev|prod>  Sync secrets to Cloudflare Workers
  stripe-listen         Start Stripe webhook forwarding for local dev

Examples:
  node scripts/dev/env-manager.js load dev
  node scripts/dev/env-manager.js upload prod
  node scripts/dev/env-manager.js download dev
  node scripts/dev/env-manager.js download dev --keys GOOGLE_CLIENT_SECRET --output /private/path/google-oauth.env
  node scripts/dev/env-manager.js check dev
  node scripts/dev/env-manager.js sync-wrangler prod
  node scripts/dev/env-manager.js stripe-listen

Prerequisites:
  - Google Cloud SDK: brew install google-cloud-sdk
  - Authenticate: gcloud auth login
  - Set project: gcloud config set project ${GCP_PROJECT_ID}
  - Stripe CLI: brew install stripe/stripe-cli/stripe

Notes:
  - Set AGLIT_ENV_SKIP_SHARED=1 to skip syncing .env.shared.
  - Override shared secret name with GCP_SHARED_SECRET_NAME.
  - Windows default: download also syncs packages/mobile-app/.env.local + android/app/release.keystore
    - Disable: set AGLIT_ENV_DOWNLOAD_MOBILE_LOCAL=0 and/or AGLIT_ENV_DOWNLOAD_ANDROID_KEYSTORE=0
  - Uploading mobile .env.local and Android keystore is opt-in:
    - AGLIT_ENV_UPLOAD_MOBILE_LOCAL=1
    - AGLIT_ENV_UPLOAD_ANDROID_KEYSTORE=1
`);
}

// Main
const [, , command, environment] = process.argv;

if (!command) {
  showUsage();
  process.exit(0);
}

switch (command) {
  case 'load':
    if (!environment || !['dev', 'prod'].includes(environment)) {
      console.error('❌ Please specify environment: dev or prod');
      process.exit(1);
    }
    const env = loadEnv(environment);
    console.log('\nMerged environment variables:');
    console.log(JSON.stringify(env, null, 2));
    break;

  case 'upload':
    if (!environment || !['dev', 'prod'].includes(environment)) {
      console.error('❌ Please specify environment: dev or prod');
      process.exit(1);
    }
    uploadToGcp(environment);
    break;

  case 'download':
    if (!environment || !['dev', 'prod'].includes(environment)) {
      console.error('❌ Please specify environment: dev or prod');
      process.exit(1);
    }
    try {
      downloadFromGcp(environment, parseSelectedDownloadArgs(process.argv.slice(4)));
    } catch (error) {
      console.error(`❌ ${error.message}`);
      process.exit(1);
    }
    break;

  case 'export-selected':
    if (!environment || !['dev', 'prod'].includes(environment)) {
      console.error('❌ Please specify environment: dev or prod');
      process.exit(1);
    }
    try {
      const selectedDownload = parseSelectedDownloadArgs(process.argv.slice(4));
      if (!selectedDownload) throw new Error('Selected export requires --keys and --output');
      const selectedSource = environment === 'prod' ? ENV_PROD : ENV_DEV;
      writeSelectedEnvFile(selectedDownload, require('dotenv').parse(fs.readFileSync(selectedSource)));
      console.log(`✅ Exported ${selectedDownload.selectedKeys.length} selected settings to ${selectedDownload.outputPath}`);
    } catch {
      console.error('❌ Selected export failed; verify selected keys and an unused output path. No credential values were logged.');
      process.exit(1);
    }
    break;

  case 'install-selected':
    if (!environment || !['dev', 'prod'].includes(environment)) {
      console.error('❌ Please specify environment: dev or prod');
      process.exit(1);
    }
    try {
      const selectedInstall = parseSelectedInstallArgs(process.argv.slice(4));
      installSelectedEnvFile(selectedInstall, environment === 'prod' ? ENV_PROD : ENV_DEV);
      console.log(`✅ Installed ${selectedInstall.selectedKeys.length} selected settings into ${environment}`);
    } catch {
      console.error('❌ Selected install failed; verify selected keys, a valid dotenv input, and regular non-symlink paths. No credential values were logged.');
      process.exit(1);
    }
    break;

  case 'check':
    if (!environment || !['dev', 'prod'].includes(environment)) {
      console.error('❌ Please specify environment: dev or prod');
      process.exit(1);
    }
    checkEnvSync(environment);
    break;

  case 'sync-wrangler':
    if (!environment || !['dev', 'prod'].includes(environment)) {
      console.error('❌ Please specify environment: dev or prod');
      process.exit(1);
    }
    syncWrangler(environment);
    break;

  case 'stripe-listen':
    startStripeListener();
    break;

  default:
    console.error(`❌ Unknown command: ${command}`);
    showUsage();
    process.exit(1);
}
