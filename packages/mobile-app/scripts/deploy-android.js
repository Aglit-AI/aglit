#!/usr/bin/env node

/**
 * Android deployment script
 * Builds Android app locally with Gradle and optionally submits to Google Play.
 * Defaults to local Gradle builds (unlimited, no EAS quota).
 * New EAS builds are retired; release artifacts are compiled locally.
 */

const { execSync, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');

async function authorizePipelineRelease() {
  if (!process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID && !process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION) return;
  if (!process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION) {
    throw new Error('Pipeline release authorization is required before store changes');
  }
  return require('../../../scripts/deploy/pipeline-release-authorize.cjs').authorizePipelineRelease();
}

const os = require('os');
const path = require('path');
const { ensureJavaHome } = require('./resolve-java');
const { scanZip: scanReleaseZip } = require('./security-scan-release');

const {operatorConfigurationRoots,readOperatorFile}=require('../../../scripts/deploy/pipeline-operator-config.cjs');
const operatorRoots=operatorConfigurationRoots({sourceRoot:path.resolve(__dirname,'../../..'),packagePath:'packages/mobile-app'});
// Load environment variables from env files
function loadEnvFile(envPath, options = {}) {
  const { override = false } = options;
  if (fs.existsSync(envPath)) {
    const envContent = readOperatorFile(envPath,{bound:operatorRoots.bound}).toString('utf8');
    envContent.split(/\r?\n/).forEach(line => {
      const trimmedLine = line.trim();
      if (!trimmedLine || trimmedLine.startsWith('#')) {
        return;
      }
      const match = trimmedLine.match(/^([^=:#]+)=(.*)$/);
      if (match) {
        const key = match[1].trim();
        const value = match[2].trim();
        if (override || !process.env[key]) {
          process.env[key] = value;
        }
      }
    });
  }
}

// Load env from repo root (shared first, then env-specific, then local override)
const rawArgs = process.argv.slice(2);
const envPreset =
  (process.env.AGLIT_ENV_PRESET || process.env.ENV_PRESET || '').trim().toLowerCase() ||
  (rawArgs.includes('--prod') || rawArgs.includes('--production') ? 'production' : '') ||
  (rawArgs.includes('--dev') || rawArgs.includes('--development') ? 'development' : '') ||
  // Deploy scripts should default to production creds.
  (process.env.NODE_ENV === 'development' ? 'development' : 'production');
const repoRoot = path.join(__dirname, '..', '..', '..');
loadEnvFile(path.join(operatorRoots.operatorRoot, '.env.shared'));
loadEnvFile(
  path.join(operatorRoots.operatorRoot, envPreset === 'development' ? '.env.development' : '.env.production')
);
loadEnvFile(path.join(operatorRoots.operatorPackageRoot, '.env.local'), { override: true });

// Configuration
const PACKAGE_JSON_PATH = path.join(__dirname, '..', 'package.json');
const APP_JSON_PATH = path.join(__dirname, '..', 'app.json');
const ANDROID_PROJECT_PATH = path.join(__dirname, '..', 'android');
const BUILD_GRADLE_PATH = path.join(ANDROID_PROJECT_PATH, 'app', 'build.gradle');
const GOOGLE_SERVICES_JSON_PATH = path.join(ANDROID_PROJECT_PATH, 'app', 'google-services.json');
const useOperatorSigner = operatorRoots.bound || operatorRoots.operatorRoot !== repoRoot;
const RELEASE_KEYSTORE_PATH = useOperatorSigner ? path.join(operatorRoots.operatorPackageRoot,'android/app/release.keystore') : path.join(ANDROID_PROJECT_PATH, 'app', 'release.keystore');
const { withReleaseSigner } = require('./android-release-signer.cjs');

function buildWithReleaseSigner(use) {
  return withReleaseSigner(envPreset, signer => {
    if (signer) return use(signer);
    if (useOperatorSigner) {
      readOperatorFile(RELEASE_KEYSTORE_PATH, { bound: true, optional: false, maximumBytes: 1048576 });
      return use({ AGLIT_PIPELINE_REQUIRE_RELEASE_SIGNER: '1', ANDROID_RELEASE_KEYSTORE_PATH: RELEASE_KEYSTORE_PATH });
    }
    ensureReleaseKeystore();
    return use({});
  });
}
const PLAY_CONSOLE_REVIEW_SCRIPT = path.join(__dirname, 'google-play-console-review.js');
const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const LOCAL_GRADLE_HOME = path.join(REPO_ROOT, '.gradle-local');

function log(message) {
  console.log(`📱 [Android Deploy] ${message}`);
}

function error(message) {
  console.error(`❌ [Android Deploy] ${message}`);
}

function success(message) {
  console.log(`✅ [Android Deploy] ${message}`);
}

const { startStage } = require('../../../scripts/deploy/build-stage.cjs');

function run(command, options = {}) {
  if (!options.silent) {
    const sanitizedCommand = options.sanitize ? sanitizeCommand(command) : command;
    log(`Running: ${sanitizedCommand}`);
  }
  const finish = /gradlew.*(?:bundleRelease|assemble)/.test(command) ? startStage('mobile-android', 'compile-sign') : () => {};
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
      const sanitizedCommand = options.sanitize ? sanitizeCommand(command) : command;
      error(`Command failed: ${sanitizedCommand}`);
      error(options.sanitize ? sanitizeCommand(err.message) : err.message);
      if (options.env?.AGLIT_PIPELINE_REQUIRE_RELEASE_SIGNER === '1' ||
          process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT !== undefined ||
          process.env.AGLIT_MOBILE_PACKAGE_SOURCE_COMMIT !== undefined) {
        throw new Error('Android native command failed; preserve its original release output');
      }
      process.exit(1);
    }
    return null;
  }
}

function sanitizeCommand(command) {
  // Avoid leaking secrets in logs (keystore passwords, etc.)
  return (
    command
      // keytool uses single-dash flags (-storepass/-keypass), some CLIs use double-dash.
      .replace(/(?:--|-)(storepass|keypass)\s+"[^"]+"/g, (_, flag) => `-${flag} "***"`)
      // Back-compat: handle sanitized printing of the long flags explicitly.
      .replace(/--(storepass|keypass)\s+"[^"]+"/g, '--$1 "***"')
      // Some tools accept raw password flags too.
      .replace(/(?:--|-)(password|pass)\s+"[^"]+"/gi, (_, flag) => `-${flag} "***"`)
      .replace(/-PANDROID_KEYSTORE_PASSWORD=("[^"]*"|\S+)/g, '-PANDROID_KEYSTORE_PASSWORD=***')
      .replace(/-PANDROID_KEY_PASSWORD=("[^"]*"|\S+)/g, '-PANDROID_KEY_PASSWORD=***')
  );
}

function quoteShellArg(value) {
  const stringValue = String(value ?? '');
  if (process.platform === 'win32') {
    return `"${stringValue.replace(/"/g, '""')}"`;
  }
  return `'${stringValue.replace(/'/g, `'\"'\"'`)}'`;
}

function runPlayConsoleReviewAutomation(action, options = {}) {
  const { artifactPath, expectedRelease, existingVersionCode, releaseName, releaseNotes, track } = options;
  if (!fs.existsSync(PLAY_CONSOLE_REVIEW_SCRIPT)) {
    throw new Error(
      `Play Console review automation helper not found: ${PLAY_CONSOLE_REVIEW_SCRIPT}`
    );
  }

  const args = [quoteShellArg(PLAY_CONSOLE_REVIEW_SCRIPT), '--action', quoteShellArg(action)];
  if (expectedRelease) {
    args.push('--expected-release', quoteShellArg(expectedRelease));
  }
  if (existingVersionCode) {
    args.push('--existing-version-code', quoteShellArg(existingVersionCode));
  }
  if (artifactPath) {
    args.push('--artifact', quoteShellArg(artifactPath));
  }
  if (releaseName) {
    args.push('--release-name', quoteShellArg(releaseName));
  }
  if (releaseNotes) {
    args.push('--release-notes', quoteShellArg(releaseNotes));
  }
  if (track) {
    args.push('--track', quoteShellArg(track));
  }

  log(`Running Google Play Console review automation: ${action}`);
  run(`node ${args.join(' ')}`, { cwd: REPO_ROOT });
}

function isPlayConsoleReviewAutomationEnabled(enabledByOption = true) {
  return (
    enabledByOption &&
    process.env.AGLIT_ANDROID_PLAY_CONSOLE_AUTOMATION !== '0' &&
    process.env.GOOGLE_PLAY_CONSOLE_AUTOMATION !== '0'
  );
}

function base64UrlEncode(value) {
  return Buffer.from(value)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function getAndroidPackageName() {
  const appJson = JSON.parse(fs.readFileSync(APP_JSON_PATH, 'utf8'));
  return appJson?.expo?.android?.package || appJson?.expo?.android?.packageName || null;
}

function getFirebaseProjectIdFromGoogleServices() {
  if (!fs.existsSync(GOOGLE_SERVICES_JSON_PATH)) {
    return null;
  }
  try {
    const googleServices = JSON.parse(fs.readFileSync(GOOGLE_SERVICES_JSON_PATH, 'utf8'));
    return googleServices?.project_info?.project_id || null;
  } catch {
    return null;
  }
}

async function firebaseRequest(url, accessToken, options = {}) {
  const quotaProject =
    process.env.GCP_PROJECT_ID ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    process.env.GCLOUD_PROJECT ||
    null;
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(quotaProject ? { 'x-goog-user-project': quotaProject } : {}),
      ...(options.headers || {}),
    },
  });

  const contentType = response.headers.get('content-type') || '';
  const responseText = await response.text();
  const payload =
    contentType.includes('application/json') && responseText
      ? JSON.parse(responseText)
      : responseText || null;

  if (!response.ok) {
    if (response.status === 403) {
      throw new Error(
        [
          `Firebase API permission denied (403) for ${url}.`,
          'Verify the provisioned Firebase service account has the existing required project permissions; no fallback or IAM changes were attempted.',
        ]
          .filter(Boolean)
          .join(' ')
      );
    }
    throw new Error(`Firebase API request failed (${response.status}); response contents withheld.`);
  }

  return payload;
}

async function syncGoogleServicesFromFirebase() {
  if (typeof fetch !== 'function') {
    throw new Error('Global fetch is not available. Use Node 18+ for Firebase sync.');
  }

  let accessToken = process.env.FIREBASE_ACCESS_TOKEN;
  if (!accessToken) {
    const {resolveGoogleServiceAccount} = require('../../../scripts/dev/google-service-account.cjs');
    const account = resolveGoogleServiceAccount({
      purpose: 'firebase',
      preset: envPreset,
      root: operatorRoots.operatorPackageRoot,
      readFile: file => readOperatorFile(file, {bound: operatorRoots.bound, optional: false, maximumBytes: 1048576}),
    });
    accessToken = await getGoogleServiceAccountAccessToken(account, 'https://www.googleapis.com/auth/cloud-platform');
  }

  const packageName = getAndroidPackageName();
  if (!packageName) {
    throw new Error('Unable to resolve Android package name from app.json.');
  }

  const projectId =
    process.env.GCP_PROJECT_ID ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    process.env.GCLOUD_PROJECT ||
    getFirebaseProjectIdFromGoogleServices();
  if (!projectId) {
    throw new Error(
      'Unable to resolve Firebase project ID. Set GCP_PROJECT_ID or ensure google-services.json has project_info.project_id.'
    );
  }
  if (!process.env.GCP_PROJECT_ID) {
    process.env.GCP_PROJECT_ID = projectId;
  }

  log(
    `Syncing google-services.json from Firebase project ${projectId} for package ${packageName}...`
  );

  const firebaseBaseUrl = 'https://firebase.googleapis.com/v1beta1';
  const appList = await firebaseRequest(
    `${firebaseBaseUrl}/projects/${projectId}/androidApps`,
    accessToken
  );
  const apps = Array.isArray(appList?.apps) ? appList.apps : [];
  const firebaseApp = apps.find(app => app?.packageName === packageName);

  if (!firebaseApp?.name) {
    throw new Error(
      [
        `Firebase Android app for package ${packageName} was not found in project ${projectId}.`,
        'Create/link the Android app in Firebase first, then retry.',
      ].join(' ')
    );
  }

  const configResponse = await firebaseRequest(
    `${firebaseBaseUrl}/${firebaseApp.name}/config`,
    accessToken
  );
  const encodedConfig = configResponse?.configFileContents;
  if (typeof encodedConfig !== 'string' || encodedConfig.trim().length === 0) {
    throw new Error(
      `Firebase config response for ${firebaseApp.name} did not include configFileContents.`
    );
  }

  let decodedConfigText;
  try {
    decodedConfigText = Buffer.from(encodedConfig, 'base64').toString('utf8');
  } catch (decodeError) {
    throw new Error(`Failed to decode Firebase configFileContents: ${decodeError.message}`);
  }

  let decodedConfig;
  try {
    decodedConfig = JSON.parse(decodedConfigText);
  } catch (parseError) {
    throw new Error(`Downloaded Firebase config is not valid JSON: ${parseError.message}`);
  }

  const downloadedClients = Array.isArray(decodedConfig?.client) ? decodedConfig.client : [];
  const packageClient = downloadedClients.find(
    client => client?.client_info?.android_client_info?.package_name === packageName
  );
  if (!packageClient) {
    throw new Error(
      `Downloaded Firebase config does not include package ${packageName}. Refusing to overwrite google-services.json.`
    );
  }

  if (fs.existsSync(GOOGLE_SERVICES_JSON_PATH)) {
    const backupPath = `${GOOGLE_SERVICES_JSON_PATH}.bak.${Date.now()}`;
    fs.copyFileSync(GOOGLE_SERVICES_JSON_PATH, backupPath);
    log(`Backed up existing google-services.json to ${backupPath}`);
  }

  fs.writeFileSync(GOOGLE_SERVICES_JSON_PATH, `${JSON.stringify(decodedConfig, null, 2)}\n`);
  success(`Synced ${GOOGLE_SERVICES_JSON_PATH} from Firebase app ${firebaseApp.name}`);
}

function validateGoogleSignInAndroidConfig() {
  const packageName = getAndroidPackageName();
  if (!packageName) {
    throw new Error('Unable to resolve Android package name from app.json.');
  }

  if (!fs.existsSync(GOOGLE_SERVICES_JSON_PATH)) {
    throw new Error(
      `Missing ${GOOGLE_SERVICES_JSON_PATH}. Download the latest Firebase config before deploying.`
    );
  }

  let googleServices;
  try {
    googleServices = JSON.parse(fs.readFileSync(GOOGLE_SERVICES_JSON_PATH, 'utf8'));
  } catch (parseError) {
    throw new Error(`Failed to parse google-services.json: ${parseError.message}`);
  }

  const clients = Array.isArray(googleServices?.client) ? googleServices.client : [];
  const packageClient = clients.find(
    client => client?.client_info?.android_client_info?.package_name === packageName
  );

  if (!packageClient) {
    throw new Error(
      `google-services.json does not include package ${packageName}. Download the Firebase config for the correct Android app.`
    );
  }

  const oauthClients = Array.isArray(packageClient.oauth_client) ? packageClient.oauth_client : [];
  const androidOauthClients = oauthClients.filter(
    oauthClient => Number(oauthClient?.client_type) === 1
  );

  if (androidOauthClients.length === 0) {
    throw new Error(
      [
        'google-services.json has no Android OAuth client (client_type=1).',
        'This can cause Google Sign-In DEVELOPER_ERROR in Play builds.',
        'Fix:',
        '1) In Firebase/Google Cloud, add SHA-1 and SHA-256 for both upload key and Play App Signing key.',
        '2) Download a fresh google-services.json for this package.',
        '3) Retry deploy.',
      ].join('\n')
    );
  }

  log(
    `Google Sign-In Android OAuth clients found: ${androidOauthClients.length} for package ${packageName}`
  );
}

function resolveAndroidHome() {
  if (process.env.ANDROID_HOME) return process.env.ANDROID_HOME;
  if (process.env.ANDROID_SDK_ROOT) return process.env.ANDROID_SDK_ROOT;
  const homeDir = os.homedir();
  const candidates = [
    path.join(homeDir, 'Library/Android/sdk'),
    path.join(homeDir, 'AppData/Local/Android/Sdk'),
    'C:\\Android\\sdk',
    path.join(homeDir, 'Android/Sdk'),
    '/opt/android-sdk',
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

async function getGoogleServiceAccountAccessToken(serviceAccount, scope = 'https://www.googleapis.com/auth/androidpublisher') {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = {
    iss: serviceAccount.client_email,
    scope,
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  };
  const unsigned = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(
    JSON.stringify(payload)
  )}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(serviceAccount.private_key);
  const jwt = `${unsigned}.${base64UrlEncode(signature)}`;

  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }).toString(),
  });

  const tokenPayload = await tokenResponse.json();
  if (!tokenResponse.ok) {
    throw new Error(
      `Google OAuth token request failed (${tokenResponse.status}); response contents withheld.`
    );
  }

  return tokenPayload.access_token;
}

async function googlePlayRequest(url, token, options = {}) {
  if (!['GET', 'HEAD'].includes(String(options.method || 'GET').toUpperCase())) {
    await authorizePipelineRelease();
  }
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });

  const contentType = response.headers.get('content-type') || '';
  const responseText = await response.text();
  const payload =
    contentType.includes('application/json') && responseText
      ? JSON.parse(responseText)
      : responseText || null;

  if (!response.ok) {
    throw new Error(
      `Google Play API request failed (${response.status}): ${JSON.stringify(payload)}`
    );
  }

  return payload;
}

function getCurrentVersion() {
  if((process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==undefined||process.env.AGLIT_MOBILE_PACKAGE_SOURCE_COMMIT!==undefined)){
    const source=execFileSync('git',['rev-parse','HEAD'],{cwd:repoRoot,encoding:'utf8',timeout:5000,maxBuffer:65536}).trim();
    return require('../../../scripts/deploy/mobile-release-version.cjs').admittedMobileVersion(repoRoot,source,'android');
  }
  const packageJson = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  return packageJson.version;
}
function bumpVersion(type = 'patch') {
  log(`Bumping ${type} version...`);

  const packageJson = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  const appJson = JSON.parse(fs.readFileSync(APP_JSON_PATH, 'utf8'));
  const currentVersion = packageJson.version;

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

function getCurrentVersionCode(authored=false) {
  if (!authored && process.env.ORG_GRADLE_PROJECT_ANDROID_VERSION_CODE !== undefined) {
    return androidVersionCode(process.env.ORG_GRADLE_PROJECT_ANDROID_VERSION_CODE);
  }
  const buildGradle = fs.readFileSync(BUILD_GRADLE_PATH, 'utf8');
  // Match the Gradle property default: Integer.parseInt(findProperty('ANDROID_VERSION_CODE') ?: '1')
  const match = buildGradle.match(/findProperty\('ANDROID_VERSION_CODE'\)\s*\?:\s*'(\d+)'/);
  if (match) return parseInt(match[1], 10);
  // Fallback: look for hardcoded versionCode
  const fallback = buildGradle.match(/versionCode\s+(\d+)/);
  return fallback ? parseInt(fallback[1], 10) : 1;
}

function incrementVersionCode() {
  const currentCode = getCurrentVersionCode();
  const newCode = currentCode + 1;

  log(`Incrementing version code: ${currentCode} → ${newCode}`);

  let buildGradle = fs.readFileSync(BUILD_GRADLE_PATH, 'utf8');
  buildGradle = buildGradle.replace(
    /findProperty\('ANDROID_VERSION_CODE'\)\s*\?:\s*'\d+'/,
    `findProperty('ANDROID_VERSION_CODE') ?: '${newCode}'`
  );
  fs.writeFileSync(BUILD_GRADLE_PATH, buildGradle);

  success(`Version code incremented to ${newCode}`);
  return newCode;
}

function updateGradleVersionName(version) {
  log(`Updating versionName in build.gradle to ${version}...`);

  let buildGradle = fs.readFileSync(BUILD_GRADLE_PATH, 'utf8');
  buildGradle = buildGradle.replace(
    /findProperty\('ANDROID_VERSION_NAME'\)\s*\?:\s*'[^']+'/,
    `findProperty('ANDROID_VERSION_NAME') ?: '${version}'`
  );
  fs.writeFileSync(BUILD_GRADLE_PATH, buildGradle);

  success(`versionName updated to ${version}`);
}

function ensureReleaseKeystore() {
  if (fs.existsSync(RELEASE_KEYSTORE_PATH)) {
    log('Release keystore found.');
    return true;
  }

  if (operatorRoots.bound || process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID || process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION || rawArgs.includes('--fresh-version-code')) {
    throw new Error('Release build requires the existing Android release signer; key generation is forbidden');
  }

  log('Release keystore not found. Generating one...');

  const password = process.env.ANDROID_KEYSTORE_PASSWORD || crypto.randomBytes(16).toString('hex');
  const alias = process.env.ANDROID_KEY_ALIAS || 'aglit-ai';

  run(
    `keytool -genkeypair -v ` +
      `-storetype PKCS12 ` +
      `-keystore "${RELEASE_KEYSTORE_PATH}" ` +
      `-alias "${alias}" ` +
      `-keyalg RSA -keysize 2048 -validity 10000 ` +
      `-storepass "${password}" ` +
      `-keypass "${password}" ` +
      `-dname "CN=Aglit AI, O=Aglit AI, L=Unknown, ST=Unknown, C=US"`,
    { sanitize: true }
  );

  success('Release keystore generated at android/app/release.keystore');

  // Persist credentials to packages/mobile-app/.env.local (ignored) instead of printing secrets.
  const envLocalPath = path.join(__dirname, '..', '.env.local');
  const existing = fs.existsSync(envLocalPath) ? fs.readFileSync(envLocalPath, 'utf8') : '';
  const lines = existing.split(/\r?\n/);
  const upsert = (key, value) => {
    const idx = lines.findIndex(l => l.startsWith(`${key}=`));
    if (idx >= 0) lines[idx] = `${key}=${value}`;
    else lines.push(`${key}=${value}`);
  };
  upsert('ANDROID_KEYSTORE_PASSWORD', password);
  upsert('ANDROID_KEY_ALIAS', alias);
  upsert('ANDROID_KEY_PASSWORD', password);
  fs.writeFileSync(envLocalPath, `${lines.filter(Boolean).join('\n')}\n`, 'utf8');
  try {
    fs.chmodSync(envLocalPath, 0o600);
  } catch {
    // ignore
  }
  log('Wrote Android keystore credentials to packages/mobile-app/.env.local (values not printed).');

  // Set in process env for this run
  process.env.ANDROID_KEYSTORE_PASSWORD = password;
  process.env.ANDROID_KEY_ALIAS = alias;
  process.env.ANDROID_KEY_PASSWORD = password;

  return true;
}

function cleanBuild(signer = {}) {
  log('Cleaning previous builds...');
  const gradlew = process.platform === 'win32' ? 'gradlew.bat' : './gradlew';
  const env = { GRADLE_USER_HOME: process.env.GRADLE_USER_HOME || LOCAL_GRADLE_HOME };
  if (signer.ANDROID_RELEASE_KEYSTORE_PATH) {
    env.ANDROID_RELEASE_KEYSTORE_PATH = signer.ANDROID_RELEASE_KEYSTORE_PATH;
    env.AGLIT_PIPELINE_REQUIRE_RELEASE_SIGNER = '1';
  }
  const cleanArgs = signer.ANDROID_RELEASE_KEYSTORE_PATH ? '--no-daemon clean' : 'clean';
  const result = run(`${gradlew} ${cleanArgs}`, { cwd: ANDROID_PROJECT_PATH, env, allowFail: true });
  if (result !== null) {
    return;
  }

  // Workaround: RN/Expo new-arch native clean can fail if codegen JNI dirs were never generated.
  // Falling back to deleting build artifacts is safer than blocking releases.
  log('Gradle clean failed; falling back to deleting build artifacts (.cxx/build)...');
  const toDelete = [
    path.join(ANDROID_PROJECT_PATH, 'app', '.cxx'),
    path.join(ANDROID_PROJECT_PATH, 'app', 'build'),
    path.join(ANDROID_PROJECT_PATH, 'build'),
  ];
  for (const dir of toDelete) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
  success('Build artifacts deleted.');
}

function buildAAB(signer = {}) {
  log('Building Android App Bundle (AAB)...');
  log('This may take several minutes...');

  const env = {};
  const androidHome = resolveAndroidHome();
  const expoProjectRoot = path.join(__dirname, '..');
  if (androidHome) {
    env.ANDROID_HOME = androidHome;
    env.ANDROID_SDK_ROOT = androidHome;
  }
  env.GRADLE_USER_HOME = process.env.GRADLE_USER_HOME || LOCAL_GRADLE_HOME;
  env.EXPO_PROJECT_ROOT = expoProjectRoot;
  env.EXPO_NO_METRO_WORKSPACE_ROOT = '1';
  env.NODE_ENV = process.env.NODE_ENV || 'production';
  if (process.env.ANDROID_KEYSTORE_PASSWORD) {
    env.ANDROID_KEYSTORE_PASSWORD = process.env.ANDROID_KEYSTORE_PASSWORD;
    env.ANDROID_KEY_ALIAS = process.env.ANDROID_KEY_ALIAS;
    env.ANDROID_KEY_PASSWORD = process.env.ANDROID_KEY_PASSWORD;
  }
  Object.assign(env, signer);

  const gradlew = process.platform === 'win32' ? 'gradlew.bat' : './gradlew';
  run(`${gradlew} --no-daemon --build-cache bundleRelease`, {
    cwd: ANDROID_PROJECT_PATH,
    env,
    sanitize: true,
  });

  const aabPath = path.join(
    ANDROID_PROJECT_PATH,
    'app',
    'build',
    'outputs',
    'bundle',
    'release',
    'app-release.aab'
  );

  if (!fs.existsSync(aabPath)) {
    error(`AAB not found at expected location: ${aabPath}`);
    throw new Error('Android native bundle output is unavailable');
  }

  success(`AAB built: ${aabPath}`);
  reclaimPipelineIntermediates();
  return aabPath;
}

// Pipeline builds keep only signed outputs. Gradle intermediates for the native
// Codex/proxy libraries are ~9 GB per build and were never reclaimed, filling
// release runners until heavy-build admission failed. Local builds keep them.
function reclaimPipelineIntermediates() {
  if (!process.env.AGLIT_PIPELINE_RUN_ID) return;
  const intermediates = path.join(ANDROID_PROJECT_PATH, 'app', 'build', 'intermediates');
  try {
    fs.rmSync(intermediates, { recursive: true, force: true });
    success(`Reclaimed Gradle intermediates: ${intermediates}`);
  } catch (cause) {
    log(`Gradle intermediates were not reclaimed: ${cause.message}`);
  }
}

function validateQaBuildArgs(args) {
  if (!args.includes('--qa-debug-signing')) return false;
  const required = ['--apk', '--build-only', '--skip-git', '--no-bump'];
  const forbidden = ['--eas', '--submit-only', '--send-for-review', '--artifact', '--track'];
  if (required.some(flag => !args.includes(flag)) ||
      args.some(arg => forbidden.some(flag => arg === flag || arg.startsWith(`${flag}=`))) ||
      process.env.GOOGLE_PLAY_SEND_FOR_REVIEW === '1') {
    throw new Error('QA debug signing requires --apk --build-only --skip-git --no-bump and forbids store submission, EAS, artifact overrides, and tracks.');
  }
  return true;
}

function buildAPK({ qaDebugSigning = false, signer = {} } = {}) {
  log(qaDebugSigning ? 'Building bundled QA APK with the existing debug signer (local install only)...' : 'Building Android APK...');
  log('This may take several minutes...');

  const env = {};
  const androidHome = resolveAndroidHome();
  const expoProjectRoot = path.join(__dirname, '..');
  if (androidHome) {
    env.ANDROID_HOME = androidHome;
    env.ANDROID_SDK_ROOT = androidHome;
  }
  env.GRADLE_USER_HOME = process.env.GRADLE_USER_HOME || LOCAL_GRADLE_HOME;
  env.EXPO_PROJECT_ROOT = expoProjectRoot;
  env.EXPO_NO_METRO_WORKSPACE_ROOT = '1';
  env.NODE_ENV = process.env.NODE_ENV || 'production';
  if (process.env.ANDROID_KEYSTORE_PASSWORD) {
    env.ANDROID_KEYSTORE_PASSWORD = process.env.ANDROID_KEYSTORE_PASSWORD;
    env.ANDROID_KEY_ALIAS = process.env.ANDROID_KEY_ALIAS;
    env.ANDROID_KEY_PASSWORD = process.env.ANDROID_KEY_PASSWORD;
  }
  Object.assign(env, signer);

  const gradlew = process.platform === 'win32' ? 'gradlew.bat' : './gradlew';
  const variant = qaDebugSigning ? 'Qa' : 'Release';
  run(`${gradlew} --no-daemon --build-cache assemble${variant}`, {
    cwd: ANDROID_PROJECT_PATH,
    env,
    sanitize: true,
  });

  const apkPath = path.join(
    ANDROID_PROJECT_PATH,
    'app',
    'build',
    'outputs',
    'apk',
    qaDebugSigning ? 'qa' : 'release',
    qaDebugSigning ? 'app-qa.apk' : 'app-release.apk'
  );

  if (!fs.existsSync(apkPath)) {
    error(`APK not found at expected location: ${apkPath}`);
    throw new Error('Android native APK output is unavailable');
  }

  success(`APK built: ${apkPath}`);
  reclaimPipelineIntermediates();
  return apkPath;
}


async function resolveGooglePlayAccessToken() {
  if (process.env.GOOGLE_PLAY_ACCESS_TOKEN) return process.env.GOOGLE_PLAY_ACCESS_TOKEN;
  const {resolveGooglePlayAccount} = require('../../../scripts/dev/google-service-account.cjs');
  const account = resolveGooglePlayAccount({
    root: operatorRoots.operatorPackageRoot,
    preset: envPreset,
    readFile: file => readOperatorFile(file, {bound: operatorRoots.bound, optional: false, maximumBytes: 1048576}),
  });
  return getGoogleServiceAccountAccessToken(account);
}

// Exact original-guest recovery observation. This never uploads, changes a
// track or commits. Reuse the normal operator credential reader in memory.
async function inspectOriginalAndroidRebootPublication() {
  const incident = require('../../../scripts/deploy/agle-android-reboot-case.json');
  if (process.platform !== 'darwin' || process.getuid() !== 501 || os.homedir() !== '/Users/admin') {
    throw new Error('Original Android recovery native user required');
  }
  const token = await resolveGooglePlayAccessToken();
  const base = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/ai.aglit.mobile/edits';
  const observations = [];
  async function request(url, method = 'GET') {
    const response = await fetch(url, {method, redirect: 'error', headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
      signal: AbortSignal.timeout(12000), ...(method === 'POST' ? {body: '{}'} : {})});
    const chunks = []; let size = 0;
    if (response.body) {
      const reader = response.body.getReader();
      try {
        for (;;) {
          const {value, done} = await reader.read(); if (done) break;
          size += value.byteLength;
          if (size > 1048576) { await reader.cancel(); throw new Error('Android recovery provider response exceeds bound'); }
          chunks.push(Buffer.from(value));
        }
      } finally { reader.releaseLock(); }
    }
    const text = Buffer.concat(chunks, size).toString('utf8');
    let body; try { body = text ? JSON.parse(text) : null; } catch { throw new Error('Android recovery provider response invalid'); }
    observations.push({route: url.slice(base.length), method, status: response.status, sha256: crypto.createHash('sha256').update(text).digest('hex')});
    return {status: response.status, body};
  }
  for (const suffix of ['', '/bundles', '/tracks/internal']) {
    const result = await request(`${base}/${incident.edit}${suffix}`);
    if (result.status !== 400 || result.body?.error?.status !== 'FAILED_PRECONDITION' ||
        typeof result.body.error.message !== 'string' || !/expired/i.test(result.body.error.message)) {
      throw new Error('Original Android edit is not verified expired');
    }
  }
  const created = await request(base, 'POST');
  if (created.status !== 200 || !/^[0-9]{1,32}$/.test(created.body?.id || '') || created.body.id === incident.edit) {
    throw new Error('Android inspection edit unavailable');
  }
  const edit = created.body.id;
  let checked = false;
  try {
    const bundles = await request(`${base}/${edit}/bundles`);
    const tracks = await request(`${base}/${edit}/tracks`);
    if (bundles.status !== 200 || !bundles.body || Object.keys(bundles.body).some(k => !['kind', 'bundles'].includes(k)) ||
        !Array.isArray(bundles.body.bundles) || bundles.body.bundles.length > 4096 ||
        bundles.body.bundles.some(b => !Number.isSafeInteger(b.versionCode) || b.versionCode >= incident.versionCode) ||
        tracks.status !== 200 || !Array.isArray(tracks.body?.tracks) || tracks.body.tracks.length > 256) {
      throw new Error('Android committed artifact inventory unavailable or changed');
    }
    for (const track of tracks.body.tracks) {
      if (typeof track.track !== 'string' || !Array.isArray(track.releases || []) || (track.releases || []).length > 256) {
        throw new Error('Android committed track inventory invalid');
      }
      for (const release of track.releases || []) {
        if (!Array.isArray(release.versionCodes) || release.versionCodes.some(code => !/^[1-9][0-9]{0,9}$/.test(String(code)) || Number(code) >= incident.versionCode)) {
          throw new Error('Android artifact is committed or track inventory unknown');
        }
      }
    }
    checked = true;
  } finally {
    const removed = await request(`${base}/${edit}`, 'DELETE');
    if (removed.status !== 204) throw new Error('Android inspection edit cleanup unconfirmed');
  }
  if (!checked) throw new Error('Android publication observation incomplete');
  return {kind: 'aglit-original-android-reboot-publication-v1', source: incident.source, edit: incident.edit,
    artifactSha256: incident.artifactSha256, versionCode: incident.versionCode, originalEditExpired: true,
    artifactNotCommitted: true, inspectionEditDeleted: true, checkedAt: new Date().toISOString(), observations};
}

function androidVersionCode(value) {
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) > 2100000000) {
    throw new Error('Invalid Android versionCode');
  }
  return Number(value);
}

// Reserve under the existing native build lease; failed builds still consume their code.
async function reserveFreshVersionCode() {
  const leaseRoot = process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT || path.join(os.homedir(), '.aglit-ai/deploy/aglit-ai/.deploy-locks');
  const pid = Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID);
  const owner = JSON.parse(fs.readFileSync(path.join(leaseRoot, 'build.lease/owner.json'), 'utf8'));
  if (!Number.isInteger(pid) || pid < 1 || owner.pid !== pid || owner.family !== 'build') throw new Error('Fresh Android versionCode requires the existing native build lease');
  process.kill(pid, 0);
  const packageName = getAndroidPackageName();
  if (!/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(packageName || '')) throw new Error('Invalid Android package identity');
  const token = await resolveGooglePlayAccessToken();
  const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${packageName}/edits`;
  const edit = await googlePlayRequest(base, token, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(20000) });
  if (typeof edit?.id !== 'string' || !edit.id) throw new Error('Play inspection edit is unconfirmed');
  const editUrl = `${base}/${encodeURIComponent(edit.id)}`;
  try {
    let maximum = getCurrentVersionCode();
    for (const [resource, key] of [['bundles', 'bundles'], ['apks', 'apks'], ['tracks', 'tracks']]) {
      const result = await googlePlayRequest(`${editUrl}/${resource}`, token, { method: 'GET', signal: AbortSignal.timeout(20000) });
      if (!result || typeof result !== 'object' || !Array.isArray(result[key] ?? [])) throw new Error('Play versionCode inventory is unconfirmed');
      for (const entry of result[key] ?? []) {
        if (resource === 'tracks' && (!Array.isArray(entry.releases ?? []) || (entry.releases ?? []).some(release => !Array.isArray(release.versionCodes ?? [])))) throw new Error('Play track versionCodes are unconfirmed');
        const codes = resource === 'tracks' ? (entry.releases ?? []).flatMap(release => release.versionCodes ?? []) : [entry.versionCode];
        for (const code of codes) maximum = Math.max(maximum, androidVersionCode(code));
      }
    }
    const directory = path.join(os.homedir(), '.aglit-ai/pipelines/release-artifacts/android');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = path.join(directory, `version-code-${packageName}.json`);
    if (fs.existsSync(file)) {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 ||
          typeof process.getuid === 'function' && (stat.uid !== process.getuid() || stat.mode & 0o077)) throw new Error('Original Android versionCode reservation required');
      const prior = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (prior.packageName !== packageName) throw new Error('Android reservation package identity changed');
      maximum = Math.max(maximum, androidVersionCode(prior.versionCode));
    }
    const versionCode = androidVersionCode(maximum + 1);
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify({ packageName, versionCode }) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, file);
    if (process.platform !== 'win32') {
      const directoryFd = fs.openSync(directory, 'r');
      try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
    }
    log(`Reserved Android versionCode ${versionCode}`);
    return versionCode;
  } finally {
    // This is an inspection edit: never commit it, upload or assign a track here.
    await googlePlayRequest(editUrl, token, { method: 'DELETE', signal: AbortSignal.timeout(20000) });
  }
}

function verifiedBundleCode(bundle, sha256, expectedVersionCode) {
  const code = String(bundle?.versionCode ?? '');
  if (!/^[1-9]\d*$/.test(code) || !Number.isSafeInteger(Number(code)) ||
      typeof bundle.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(bundle.sha256) || bundle.sha256.toLowerCase() !== sha256 ||
      expectedVersionCode !== undefined && code !== String(expectedVersionCode)) {
    throw new Error('Google Play bundle identity/digest does not match the local AAB; refusing track changes');
  }
  return code;
}

async function submitToGooglePlay(artifactPath, track, options = {}) {
  const { consoleAutomation = true, sendForReview = false } = options;
  log('Submitting Android app to Google Play...');

  if (typeof fetch !== 'function') {
    throw new Error('Global fetch is not available. Use Node 18+ to submit to Google Play.');
  }

  const packageName = getAndroidPackageName();
  if (!packageName) {
    throw new Error('Android package name not found in app.json (expo.android.package)');
  }

  if(options.includeInternalTrack){
    if(track!=='production')throw new Error('Paired Android release requires the production track');
    if(process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID&&(await authorizePipelineRelease())?.pairedMobileRelease!==true)throw new Error('Paired Android targets are not authorized');
  }
  const shouldAutomateConsoleReview =
    sendForReview && isPlayConsoleReviewAutomationEnabled(consoleAutomation);

  const resolvedArtifact =
    artifactPath ||
    path.join(
      ANDROID_PROJECT_PATH,
      'app',
      'build',
      'outputs',
      'bundle',
      'release',
      'app-release.aab'
    );

  if (!fs.existsSync(resolvedArtifact)) {
    throw new Error('Android App Bundle is missing; build first or pass --artifact <path>');
  }

  // Last-chance scan for submit-only mode where main() didn't have an artifactPath.
  securityScanReleaseArtifact(resolvedArtifact);

  const accessToken = await resolveGooglePlayAccessToken();

  const baseUrl = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${packageName}`;

  if (options.packageProductionReceipt !== undefined && options.packageProductionReceipt !== null) {
    if (track !== 'production' || !sendForReview || consoleAutomation !== false || options.includeInternalTrack) {
      throw new Error('Package production continuation requires production review without Console automation or another internal assignment');
    }
    return require('./android-package-production.cjs').continueProduction({receiptFile:options.packageProductionReceipt,artifactPath:resolvedArtifact,packageName,accessToken});
  }

  log(`Creating edit for ${packageName}...`);
  const edit = await googlePlayRequest(`${baseUrl}/edits`, accessToken, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });

  const editId = edit.id;
  if (!editId) {
    throw new Error(`Edit ID missing in response: ${JSON.stringify(edit)}`);
  }

  log(`Created Play edit: ${editId}`);

  let versionCode = null;
  log('Uploading AAB to Google Play...');
  const bundleData = fs.readFileSync(resolvedArtifact);
  const bundleSha256 = crypto.createHash('sha256').update(bundleData).digest('hex');
  const uploadBaseUrl = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${packageName}`;
  const finishUpload = startStage('mobile-android', 'play-upload');
  const recordUploadTiming = status => {
    try { finishUpload(status); }
    catch { log('Could not retain the Play upload timing'); }
  };
  try {
    const uploadResult = await googlePlayRequest(
      `${uploadBaseUrl}/edits/${editId}/bundles?uploadType=media`,
      accessToken,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: bundleData,
      }
    );
    versionCode = verifiedBundleCode(uploadResult, bundleSha256);
    recordUploadTiming('succeeded');
  } catch (uploadError) {
    recordUploadTiming('failed');
    const errorMessage = uploadError instanceof Error ? uploadError.message : String(uploadError);
    const duplicateVersionMatch = errorMessage.match(/Version code\s+(\d+)\s+has already been used/i);
    if (!duplicateVersionMatch) {
      throw uploadError;
    }
    if (process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID) {
      throw new Error('Pipeline refuses to reuse an existing Play version code without artifact provenance');
    }
    const listed = await googlePlayRequest(`${baseUrl}/edits/${editId}/bundles`, accessToken, { method: 'GET' });
    const matches = (Array.isArray(listed?.bundles) ? listed.bundles : []).filter(bundle => String(bundle.versionCode) === duplicateVersionMatch[1]);
    if (matches.length !== 1) throw new Error('Existing Google Play version cannot be verified against the local AAB');
    versionCode = verifiedBundleCode(matches[0], bundleSha256, duplicateVersionMatch[1]);
    log(
      `AAB version code ${versionCode} has the exact verified local SHA256; reusing it for track assignment.`
    );
  }

  const releaseName = `v${getCurrentVersion()} (${versionCode})`;
  const releaseNotes = `[en-US] Automated internal testing build ${getCurrentVersion()} (${versionCode})`;
  const releaseTrack = track || process.env.GOOGLE_PLAY_TRACK || 'internal';

  log(`Assigning release to ${releaseTrack} track...`);
  await Promise.all((options.includeInternalTrack?['internal',releaseTrack]:[releaseTrack]).map(targetTrack=>googlePlayRequest(`${baseUrl}/edits/${editId}/tracks/${targetTrack}`, accessToken, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      releases: [
        {
          name: releaseName,
          status: 'completed',
          versionCodes: [String(versionCode)],
        },
      ],
    }),
  })));

  for(const targetTrack of options.includeInternalTrack?['internal',releaseTrack]:[releaseTrack]){
    const observed=await googlePlayRequest(`${baseUrl}/edits/${editId}/tracks/${targetTrack}`,accessToken,{method:'GET'});
    if(observed.track!==targetTrack||!observed.releases?.some(r=>r.versionCodes?.includes(String(versionCode))))throw new Error('Google Play target did not retain the uploaded version code');
  }

  if (shouldAutomateConsoleReview) {
    runPlayConsoleReviewAutomation('remove-current-review');
  }

  log(sendForReview ? 'Committing edit and sending for review...' : 'Committing edit...');
  // Preserve existing reviews unless this invocation explicitly owns Console review replacement.
  const reviewBehavior = shouldAutomateConsoleReview ? '' : 'changesInReviewBehavior=ERROR_IF_IN_REVIEW';
  const commitUrl = (deferReview = false) => baseUrl + '/edits/' + editId + ':commit' +
    ([deferReview ? 'changesNotSentForReview=true' : '', reviewBehavior].filter(Boolean).length ?
      '?' + [deferReview ? 'changesNotSentForReview=true' : '', reviewBehavior].filter(Boolean).join('&') : '');
  let committedPendingConsoleReview = false;
  let submittedViaConsoleReview = false;
  if (sendForReview) {
    try {
      await googlePlayRequest(commitUrl(), accessToken, {
        method: 'POST',
      });
    } catch (commitError) {
      const errorMessage = commitError instanceof Error ? commitError.message : String(commitError);
      const shouldCommitWithoutReview =
        errorMessage.includes('Changes cannot be sent for review automatically') ||
        errorMessage.includes('changesNotSentForReview to true');
      if (!shouldCommitWithoutReview) {
        const needsConsoleDraft =
          shouldAutomateConsoleReview &&
          artifactPath &&
          errorMessage.includes('Foreground Service permissions');
        if (needsConsoleDraft) {
          log(
            'Play blocked API commit on a Foreground Service declaration. Preparing a Console draft with browser automation...'
          );
          runPlayConsoleReviewAutomation('prepare-track-draft', {
            artifactPath,
            existingVersionCode: versionCode,
            releaseName,
            releaseNotes,
            track: releaseTrack,
          });
        }
        throw commitError;
      }
      log(
        'Play requires review submission from the Console UI; committing edit with changesNotSentForReview=true...'
      );
      await googlePlayRequest(
        commitUrl(true),
        accessToken,
        {
          method: 'POST',
        }
      );
      committedPendingConsoleReview = true;
    }
  } else {
    try {
      // Some Play Console states require this flag so commits don't auto-send for review.
      await googlePlayRequest(
        commitUrl(true),
        accessToken,
        {
          method: 'POST',
        }
      );
    } catch (commitError) {
      const errorMessage = commitError instanceof Error ? commitError.message : String(commitError);
      const shouldRetryWithoutFlag =
        errorMessage.includes('changesNotSentForReview') &&
        errorMessage.includes('must not be set');
      if (!shouldRetryWithoutFlag) {
        const needsConsoleDraft =
          shouldAutomateConsoleReview &&
          artifactPath &&
          errorMessage.includes('Foreground Service permissions');
        if (needsConsoleDraft) {
          log(
            'Play blocked API commit on a Foreground Service declaration. Preparing a Console draft with browser automation...'
          );
          runPlayConsoleReviewAutomation('prepare-track-draft', {
            artifactPath,
            existingVersionCode: versionCode,
            releaseName,
            releaseNotes,
            track: releaseTrack,
          });
        }
        throw commitError;
      }
      log('Play rejected changesNotSentForReview flag; retrying commit without it...');
      await googlePlayRequest(commitUrl(), accessToken, {
        method: 'POST',
      });
    }
  }

  if (committedPendingConsoleReview && shouldAutomateConsoleReview) {
    runPlayConsoleReviewAutomation('send-latest-for-review', { expectedRelease: releaseName });
    committedPendingConsoleReview = false;
    submittedViaConsoleReview = true;
  }

  if(process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID){
    fs.writeFileSync(path.join(path.dirname(resolvedArtifact),'play-targets.json'),JSON.stringify({jobId:process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID,source:process.env.AGLIT_DEPLOY_SOURCE_REVISION,versionCode:String(versionCode),sha256:crypto.createHash('sha256').update(bundleData).digest('hex'),tracks:options.includeInternalTrack?['internal',releaseTrack]:[releaseTrack],reviewState:committedPendingConsoleReview?'pending-console-submission':sendForReview?'submitted':'not-requested',checkedAt:Date.now()})+'\n',{flag:'wx',mode:0o600});
    if(committedPendingConsoleReview)throw new Error('Google Play committed tracks but requires Console review submission; retained bundle must not be uploaded again');
  }

  success(
    submittedViaConsoleReview
      ? `Android app submitted to Google Play review via Play Console automation (${releaseTrack} track)`
      : committedPendingConsoleReview
        ? `Android app committed to Google Play Console and is pending manual Console review submission (${releaseTrack} track)`
        : sendForReview
          ? `Android app submitted to Google Play review (${releaseTrack} track)`
          : `Android app submitted to Google Play Console (${releaseTrack} track)`
  );
  return { versionCode: String(versionCode), sha256: bundleSha256 };
}

function commitAndTag(version, versionCode) {
  log('Committing version bump...');

  const packageDir = path.join(__dirname, '..');

  try {
    run('git add package.json app.json android/app/build.gradle', { cwd: packageDir });
    run(
      `git commit -m "chore(mobile): bump Android version to ${version} (code ${versionCode}) [skip ci]"`,
      { cwd: packageDir }
    );

    run(`git tag mobile-android-v${version}`, { cwd: packageDir });
    run('git push origin master', { cwd: packageDir });
    run(`git push origin mobile-android-v${version}`, { cwd: packageDir });

    success('Version committed and pushed');
    return true;
  } catch (err) {
    log(
      `Post-deploy git step failed after Android submission completed: ${err instanceof Error ? err.message : String(err)}`
    );
    return false;
  }
}

function showHelp() {
  console.log(`
📱 Android Deployment (Local Gradle Build)

Usage: pnpm run deploy:android [version-type] [options]

Version Types:
  patch (default) - Increment patch version (0.1.0 → 0.1.1)
  minor           - Increment minor version (0.1.0 → 0.2.0)
  major           - Increment major version (0.1.0 → 1.0.0)

Options:
  --dry-run, -n      - Show what would happen without making changes
  --qa-debug-signing - Bundled local QA APK signed to update an existing debug app; requires --apk --build-only --skip-git --no-bump
  --build-only       - Build without upload, version bump or Git commit/push
  --submit-only      - Submit latest build without rebuilding
  --apk              - Build APK instead of AAB (for direct install)
  --no-bump          - Skip version bump (use current version)
  --fresh-version-code - Admitted Package CD build only: reserve a Play-checked code without editing tracked versions; requires the native lease
  --no-version-bump  - Keep current app version but still increment Android versionCode
  --skip-clean       - Skip Gradle clean step
  --skip-git         - Skip git commit/tag/push
  --track <name>     - Google Play track (internal, alpha, beta, production)
  --include-internal-track - Assign the same production bundle to internal testing in one edit
  --artifact <path>  - Override artifact path for submission
  --send-for-review  - Send Play changes for review; uses Play Console automation when API review send is blocked
  --no-console-automation - Disable Play Console UI automation fallback for review send/cancel
  --package-production-receipt <path> - Continue the exact saved internal AAB into production without uploading it again
  --sync-google-services - Refresh android/app/google-services.json from Firebase using Keychain credentials
  --android-only     - (Legacy) Android only mode (default behavior)

Examples:
  pnpm run deploy:android                  # Build AAB locally + submit
  pnpm run deploy:android minor            # Minor version bump
  pnpm run deploy:android -- --build-only  # Build without store submission
  pnpm run deploy:android -- --apk         # Build APK for direct install
  pnpm run deploy:android -- --send-for-review --track production
  pnpm run deploy:android -- --dry-run     # Test without changes

This command will:
1. Bump version in package.json, app.json, and build.gradle
2. Increment Android versionCode
3. Build AAB locally with ./gradlew bundleRelease
4. Submit build to Google Play Console (internal track by default)
5. Commit and push the version bump with git tag

Requirements:
- Android SDK (ANDROID_HOME set)
- JDK matching .java-version (currently JDK 17)
- Release keystore at android/app/release.keystore (auto-generated if missing)
- For Google Play submission: GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH in .env.local
- For Play Console review automation: Aglit Browser Use logged into developers@aglit.ai
`);
}

function securityScanReleaseArtifact(artifactPath) {
  if (!artifactPath) {
    // Submit-only resolves and scans its selected AAB before upload.
    log('Skipping release security scan (no local artifact path available)');
    return;
  }
  if (!fs.existsSync(artifactPath)) {
    error(`Release security scan failed: artifact not found: ${artifactPath}`);
    process.exit(1);
  }
  log(`Running release security scan (${path.basename(artifactPath)})...`);
  const finishScan = startStage('mobile-android', 'artifact-inspection');
  let findings;
  try {
    findings = scanReleaseZip(artifactPath);
    finishScan(findings.length === 0 ? 'succeeded' : 'failed');
  } catch (scanError) {
    finishScan('failed');
    throw scanError;
  }
  if (findings.length > 0) {
    error('Release security scan failed: potential credential leak detected');
    for (const f of findings) {
      error(`- ${f.type}:${f.name} in ${f.file}`);
    }
    process.exit(1);
  }
  success('Release security scan passed');
}

async function main() {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    showHelp();
    return;
  }

  if (args.some(arg => arg === '--eas' || arg.startsWith('--eas='))) {
    throw new Error('EAS builds are retired. Use the local Gradle build.');
  }
  const qaDebugSigning = validateQaBuildArgs(args);
  const isDryRun = args.includes('--dry-run') || args.includes('-n');
  const buildOnly = args.includes('--build-only');
  const submitOnly = args.includes('--submit-only');
  const buildAPKFlag = args.includes('--apk');
  const skipVersionBump = buildOnly || args.includes('--no-bump');
  const skipMarketingVersionBump = args.includes('--no-version-bump');
  const skipClean = args.includes('--skip-clean');
  const skipGit = buildOnly || args.includes('--skip-git');
  const freshVersionCode = args.includes('--fresh-version-code');
  if (freshVersionCode && (!buildOnly || !skipVersionBump || !skipGit || submitOnly || buildAPKFlag || qaDebugSigning)) {
    throw new Error('--fresh-version-code requires --build-only --no-bump --skip-git for a release AAB');
  }
  if(freshVersionCode && (!/^[a-f0-9]{40}$/.test(process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT||'') || execFileSync('git',['rev-parse','HEAD'],{cwd:repoRoot,encoding:'utf8',timeout:5000,maxBuffer:65536}).trim()!==process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT))throw new Error('Fresh Android version codes require the exact admitted Package CD release source');
  if(buildOnly && process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==undefined && !freshVersionCode)throw new Error('Mobile CD build requires a fresh native Android release identity');
  const consoleAutomation = !args.includes('--no-console-automation');
  const sendForReview =
    args.includes('--send-for-review') || process.env.GOOGLE_PLAY_SEND_FOR_REVIEW === '1';
  const syncGoogleServices =
    args.includes('--sync-google-services') ||
    process.env.AGLIT_ANDROID_SYNC_GOOGLE_SERVICES === '1';
  const trackIndex = args.findIndex(arg => arg === '--track');
  const trackInline = args.find(arg => arg.startsWith('--track='));
  const track = trackInline
    ? trackInline.split('=')[1]
    : trackIndex !== -1
      ? args[trackIndex + 1]
      : null;

  const artifactIndex = args.findIndex(arg => arg === '--artifact');
  const artifactInline = args.find(arg => arg.startsWith('--artifact='));
  const artifactOverride = artifactInline
    ? artifactInline.split('=')[1]
    : artifactIndex !== -1
      ? args[artifactIndex + 1]
      : null;

  const productionReceiptIndex = args.indexOf('--package-production-receipt');
  if (args.some(arg => arg.startsWith('--package-production') && arg !== '--package-production-receipt')) throw new Error('Use --package-production-receipt followed by its exact saved receipt path');
  const packageProductionReceipt = productionReceiptIndex === -1 ? null : args[productionReceiptIndex + 1];
  if (productionReceiptIndex !== -1 && (args.lastIndexOf('--package-production-receipt') !== productionReceiptIndex ||
      !packageProductionReceipt || !path.isAbsolute(packageProductionReceipt) || !submitOnly || !skipVersionBump || !skipGit || buildOnly || buildAPKFlag || qaDebugSigning ||
      isDryRun || track !== 'production' || !sendForReview || consoleAutomation || args.includes('--include-internal-track'))) {
    throw new Error('Use the saved Android package production command; no upload, build or Console fallback is permitted');
  }

  const ignoredIndexes = new Set();
  if (trackIndex !== -1) {
    ignoredIndexes.add(trackIndex);
    if (args[trackIndex + 1]) ignoredIndexes.add(trackIndex + 1);
  }
  if (trackInline) {
    ignoredIndexes.add(args.indexOf(trackInline));
  }
  if (artifactIndex !== -1) {
    ignoredIndexes.add(artifactIndex);
    if (args[artifactIndex + 1]) ignoredIndexes.add(artifactIndex + 1);
  }
  if (artifactInline) {
    ignoredIndexes.add(args.indexOf(artifactInline));
  }
  if (productionReceiptIndex !== -1) { ignoredIndexes.add(productionReceiptIndex); ignoredIndexes.add(productionReceiptIndex + 1); }

  const versionType =
    args.find((arg, index) => !arg.startsWith('-') && !ignoredIndexes.has(index)) || 'patch';

  // Validate version type
  if (!['patch', 'minor', 'major'].includes(versionType)) {
    error(`Invalid version type: ${versionType}`);
    error('Valid types: patch, minor, major');
    process.exit(1);
  }

  log('Starting Android deployment...');
  log(`Version bump type: ${versionType}`);
  if (isDryRun) log('DRY RUN MODE - No files will be modified');
  if (buildOnly) log('Build only - skipping Google Play submission');
  if (submitOnly) log('Submit only - using latest build');
  if (buildAPKFlag) log('Building APK (instead of AAB)');
  if (skipVersionBump) log('Skipping version bump (using current version)');
  if (skipMarketingVersionBump) log('Keeping current app version and incrementing versionCode');
  if (skipClean) log('Skipping Gradle clean step');
  if (skipGit) log('Skipping git commit/tag/push');
  if (sendForReview) {
    log(
      consoleAutomation
        ? 'Will cancel current Play review changes and send latest changes via Play Console automation when needed'
        : 'Will send Google Play changes for review on commit without Console automation fallback'
    );
  }
  if (syncGoogleServices) log('Will sync google-services.json from Firebase using Keychain credentials');
  if (track) log(`Using Google Play track: ${track}`);
  if (artifactOverride) log(`Using artifact path: ${artifactOverride}`);

  // Check if we're in the right directory
  if (!fs.existsSync(PACKAGE_JSON_PATH)) {
    error('Run this script from the mobile-app package directory');
    process.exit(1);
  }

  // Check prerequisites for local builds
  if (!submitOnly) {
    const androidHome = resolveAndroidHome();
    if (!androidHome) {
      error('ANDROID_HOME not set and SDK not found at ~/Library/Android/sdk');
      error('Set ANDROID_HOME or install Android SDK. See MOBILE_DEPLOYMENT.md.');
      process.exit(1);
    }
    log(`Using Android SDK: ${androidHome}`);
    process.env.ANDROID_HOME = androidHome;
    process.env.ANDROID_SDK_ROOT = androidHome;

    // Ensure the correct JDK is selected (reads .java-version lock file)
    ensureJavaHome();

    // Check Gradle wrapper
    const gradlewPath = path.join(ANDROID_PROJECT_PATH, 'gradlew');
    if (!fs.existsSync(gradlewPath)) {
      error('Gradle wrapper not found at android/gradlew');
      error('Run "npx expo prebuild" to generate Android project');
      process.exit(1);
    }
  }

  try {
    if (!submitOnly) {
      if (syncGoogleServices) {
        if (isDryRun) {
          log('Dry run: would sync google-services.json from Firebase using Keychain credentials');
        } else {
          await syncGoogleServicesFromFirebase();
        }
      }
      validateGoogleSignInAndroidConfig();
    }

    if (isDryRun) {
      const currentVersion = getCurrentVersion();
      const currentCode = getCurrentVersionCode(buildOnly&&!freshVersionCode);
      log(`Current version: ${currentVersion} (code ${currentCode})`);
      if (freshVersionCode) log('Would inspect Play and reserve a fresh versionCode while preserving tracked version metadata');

      if (!skipVersionBump) {
        // Compute new version without writing
        const [major, minor, patchNum] = currentVersion.split('.').map(Number);
        const newVersion = skipMarketingVersionBump
          ? currentVersion
          : versionType === 'major'
            ? `${major + 1}.0.0`
            : versionType === 'minor'
              ? `${major}.${minor + 1}.0`
              : `${major}.${minor}.${patchNum + 1}`;

        log(`Would bump to: ${newVersion} (code ${currentCode + 1})`);
      } else {
        log(`Would keep version: ${currentVersion} (code ${currentCode})`);
      }
      if (!submitOnly) {
        log(
          `Would build ${buildAPKFlag ? 'APK' : 'AAB'} locally`
        );
      }
      if (!buildOnly) {
        log(
          `Would submit to Google Play (${track || process.env.GOOGLE_PLAY_TRACK || 'internal'} track)${
            sendForReview ? ' and send for review' : ''
          }`
        );
      }
      log('Would commit and push changes');
      success('Dry run completed - no changes made');
      return;
    }

    // Keep signing admission before version changes or provider allocations.
    if (!submitOnly && useOperatorSigner) buildWithReleaseSigner(() => {});

    // 1. Bump version and version code (unless submit-only or skipVersionBump)
    let newVersion = getCurrentVersion();
    let newVersionCode = packageProductionReceipt ? null : getCurrentVersionCode(buildOnly&&!freshVersionCode);
    if (!submitOnly && !skipVersionBump) {
      if (!skipMarketingVersionBump) {
        newVersion = bumpVersion(versionType);
      }
      updateGradleVersionName(newVersion);
      newVersionCode = incrementVersionCode();
    }
    if (freshVersionCode) {
      newVersionCode = await reserveFreshVersionCode();
      process.env.ORG_GRADLE_PROJECT_ANDROID_VERSION_CODE = String(newVersionCode);
      if((process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==undefined||process.env.AGLIT_MOBILE_PACKAGE_SOURCE_COMMIT!==undefined))process.env.ORG_GRADLE_PROJECT_ANDROID_VERSION_NAME=newVersion;
    }
    if(buildOnly&&!freshVersionCode){
      process.env.ORG_GRADLE_PROJECT_ANDROID_VERSION_CODE=String(newVersionCode);
      process.env.ORG_GRADLE_PROJECT_ANDROID_VERSION_NAME=newVersion;
    }

    // 2. Build (unless submit-only)
    let artifactPath = artifactOverride;
    if (!submitOnly) {
      const build = (signer = {}) => {
        if (!skipClean) cleanBuild(signer);
        return buildAPKFlag ? buildAPK({ qaDebugSigning, signer }) : buildAAB(signer);
      };
      artifactPath = qaDebugSigning && !useOperatorSigner ? build() : buildWithReleaseSigner(build);
      if(freshVersionCode||buildOnly&&!buildAPKFlag){
        const identity=require('./android-package-identity.cjs').readAndroidIdentity(artifactPath);
        if(identity.version!==newVersion||Number(identity.build)!==newVersionCode)throw new Error('Built AAB differs from its admitted native version');
      }
    }

    // Build-only scans the local artifact. Submission scans its resolved AAB
    // before authentication or any edit, so a combined release scans once.
    if (buildOnly) securityScanReleaseArtifact(artifactPath);

    // 3. Submit to Google Play (unless build-only)
    if (!buildOnly) {
      const submitted = await submitToGooglePlay(artifactPath, track, { consoleAutomation, sendForReview, includeInternalTrack: args.includes('--include-internal-track'), packageProductionReceipt });
      newVersionCode = androidVersionCode(submitted.versionCode);
    } else {
      success(`Build complete! Artifact: ${artifactPath}`);
      log(qaDebugSigning ? 'QA artifact: local device installation only; never submit this debug-signed APK to a store.' : 'To submit later, run with --submit-only');
    }

    // 4. Commit and push (unless submit-only or explicitly skipped)
    if (!submitOnly && !skipGit) {
      commitAndTag(newVersion, newVersionCode);
    }

    success(`Android deployment complete! Version ${newVersion} (code ${newVersionCode})`);
    if (!buildOnly) {
      success('Check status: https://play.google.com/console');
    }
  } catch (err) {
    error(`Deployment failed: ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { inspectOriginalAndroidRebootPublication, validateQaBuildArgs, verifiedBundleCode, androidVersionCode, reserveFreshVersionCode, main, bumpVersion, buildAAB, buildAPK, submitToGooglePlay };
