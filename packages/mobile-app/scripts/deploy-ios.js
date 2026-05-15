#!/usr/bin/env node

/**
 * iOS deployment script
 * Builds and submits iOS app using Xcode
 */

const { execSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { scanZip: scanReleaseZip } = require('./security-scan-release');

// Load environment variables from env files
function loadEnvFile(envPath, options = {}) {
  const { override = false } = options;
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf8');
    envContent.split('\n').forEach(line => {
      const match = line.match(/^([^=:#]+)=(.*)$/);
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

// Load env from repo root (shared first, then development, then local override)
const repoRoot = path.join(__dirname, '..', '..', '..');
loadEnvFile(path.join(repoRoot, '.env.shared'));
const rawArgs = process.argv.slice(2);
const envPreset =
  (process.env.AGLIT_ENV_PRESET || process.env.ENV_PRESET || '').trim().toLowerCase() ||
  (rawArgs.includes('--prod') || rawArgs.includes('--production') ? 'production' : '') ||
  (rawArgs.includes('--dev') || rawArgs.includes('--development') ? 'development' : '') ||
  // Deploy scripts should default to production creds.
  (process.env.NODE_ENV === 'development' ? 'development' : 'production');
const rootEnvFile = envPreset === 'development' ? '.env.development' : '.env.production';
loadEnvFile(path.join(repoRoot, rootEnvFile));
loadEnvFile(path.join(repoRoot, '.env.local'), { override: true });

// Configuration
const PACKAGE_JSON_PATH = path.join(__dirname, '..', 'package.json');
const APP_JSON_PATH = path.join(__dirname, '..', 'app.json');
const IOS_PROJECT_PATH = path.join(__dirname, '..', 'ios');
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

function executeToolIpc(agentId, requestBody, timeoutMs) {
  return callIpc(
    {
      method: 'POST',
      path: `/agents/${encodeURIComponent(agentId)}/tools/execute`,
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

function resolveSigningConfig() {
  const bundleId = process.env.APPLE_BUNDLE_ID || 'ai.aglit.mobile';
  const teamId = process.env.APPLE_TEAM_ID || '8DVJD3J343';
  const requestedStyle = (process.env.IOS_SIGNING_STYLE || 'automatic').toLowerCase();
  if (requestedStyle !== 'automatic') {
    log(
      `IOS_SIGNING_STYLE=${requestedStyle} requested; using automatic signing to avoid Xcode-managed profile errors.`
    );
  }
  return { bundleId, teamId, signingStyle: 'automatic' };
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
    process.exit(1);
  }

  const sourceAlphaState = getImageAlphaState(IOS_ICON_SOURCE_PATH);
  if (sourceAlphaState !== 'no') {
    error(
      `iOS icon source still has an alpha channel: ${IOS_ICON_SOURCE_PATH}. Regenerate it as an opaque 1024x1024 PNG before deploying.`
    );
    process.exit(1);
  }

  fs.copyFileSync(IOS_ICON_SOURCE_PATH, IOS_APP_ICON_PATH);

  const destinationAlphaState = getImageAlphaState(IOS_APP_ICON_PATH);
  if (destinationAlphaState !== 'no') {
    error(`Native iOS app icon still has an alpha channel after sync: ${IOS_APP_ICON_PATH}`);
    process.exit(1);
  }

  success('Native iOS app icon synchronized');
}

function cleanBuild() {
  log('Cleaning previous builds...');
  // Force a generic destination to avoid requiring an unlocked physical device during clean.
  run(
    `xcodebuild clean -workspace ${WORKSPACE} -scheme ${SCHEME} -configuration Release -destination "generic/platform=iOS"`,
    {
      cwd: IOS_PROJECT_PATH,
    }
  );
}

function buildArchive(exportPath, signingConfig) {
  log('Building iOS archive...');
  log('This may take several minutes...');

  const archivePath = path.join(exportPath, `${SCHEME}.xcarchive`);

  // Sign during archive to ensure entitlements (including Sign In with Apple) are properly embedded
  run(
    `xcodebuild archive \
      -workspace ${WORKSPACE} \
      -scheme ${SCHEME} \
      -configuration Release \
      -archivePath "${archivePath}" \
      -destination "generic/platform=iOS" \
      DEVELOPMENT_TEAM=${signingConfig.teamId} \
      CODE_SIGN_STYLE=Automatic \
      -allowProvisioningUpdates`,
    { cwd: IOS_PROJECT_PATH }
  );

  success('Archive created successfully');
  return archivePath;
}

function exportArchive(archivePath, exportPath, signingConfig) {
  log('Exporting IPA for App Store...');

  // Create export options plist for App Store distribution
  const exportOptionsPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>method</key>
    <string>app-store</string>
    <key>teamID</key>
    <string>${signingConfig.teamId}</string>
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

  const executorAgentId = process.env.AGLIT_DEPLOY_AGENT_ID || 'root-agent';
  const targetAgentId = process.env.AGLIT_DEPLOY_TARGET_AGENT_ID || executorAgentId;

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
        agent_id: targetAgentId,
        enable_agent_mode: true,
        reason: 'CI: App Store Connect submit for review',
      },
    },
    context: { sessionId, agentId: executorAgentId },
  };

  log(`Starting agentic App Store submission chat via ${baseUrl} (executor=${executorAgentId})...`);

  let parsed;
  try {
    parsed = await executeToolIpc(executorAgentId, requestBody, 60000);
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
    executorAgentId,
    targetAgentId,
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
    executorAgentId,
    targetAgentId,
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
          agent_id: targetAgentId,
          session_id: createdSessionId,
          limit: 50,
          reason: 'Check App Store Connect submission status',
        },
      },
      context: { sessionId: `deploy-ios-poll-${createdSessionId}`, agentId: executorAgentId },
    };

    let parsed;
    try {
      parsed = await executeToolIpc(executorAgentId, requestBody, 60000);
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

  // Commit the version bump and build number
  run(
    `git add package.json app.json ios/AglitAI/Info.plist ios/AglitAI.xcodeproj/project.pbxproj`,
    { cwd: packageDir }
  );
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
- Optional overrides:
  * APPLE_TEAM_ID - Override the default Team ID
- Valid signing certificates in Keychain
- Provisioning profiles configured in Xcode
`);
}

async function main() {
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

  const signingConfig = resolveSigningConfig();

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
      log(
        signingConfig.hasProfiles
          ? `Using manual signing profiles:\n- ${signingConfig.appProfileName}\n- ${signingConfig.extensionProfileName}`
          : 'Manual signing profiles not found.'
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

      syncIosAppIcon();
      cleanBuild();
      const archivePath = buildArchive(exportPath, signingConfig);
      ipaPath = exportArchive(archivePath, exportPath, signingConfig);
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

    // 3. Security scan before any upload step.
    securityScanReleaseArtifact(ipaPath);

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
  void main();
}

module.exports = { main, bumpVersion, buildArchive, exportArchive, uploadToAppStore };
