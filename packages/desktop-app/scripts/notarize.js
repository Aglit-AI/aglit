#!/usr/bin/env node

/**
 * Notarization script for electron-builder
 * This is called as an afterSign hook
 */

const path = require('path');
const os = require('os');
const { parseEnv } = require('node:util');

const timerStarts = new Map();
const ts = () => new Date().toISOString();
const log = msg => console.log(`[${ts()}] ${msg}`);
const warn = msg => console.warn(`[${ts()}] ${msg}`);
const err = msg => console.error(`[${ts()}] ${msg}`);
const startTimer = label => {
  timerStarts.set(label, Date.now());
  log(`⏱️ START ${label}`);
};
const endTimer = label => {
  const start = timerStarts.get(label);
  const duration = start ? `${((Date.now() - start) / 1000).toFixed(1)}s` : 'unknown';
  log(`✅ END ${label} (${duration})`);
};

exports.default = async function notarizing(context) {
  const { electronPlatformName, appOutDir } = context;

  // Only notarize macOS builds
  if (electronPlatformName !== 'darwin') {
    log('⏭️  Skipping notarization (not macOS)');
    return;
  }

  const publicDesktopRelease = process.env.AGLIT_GITHUB_RELEASE === '1' &&
    process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app';
  // The admitted private signer disables identity discovery deliberately; it
  // selects the exact company identity from its owned temporary Keychain.
  let privateDesktopSigning = false;
  let signingKeychain = process.env.CSC_KEYCHAIN;
  if (publicDesktopRelease && process.env.AGLIT_MAC_SIGNING_CONTEXT &&
      process.env.SKIP_CODE_SIGNING !== '1') {
    const signing = require('../../../scripts/deploy/macos-signing-keychain.cjs').signingEnvironment();
    signingKeychain = signing.CSC_KEYCHAIN;
    privateDesktopSigning = true;
  }
  if (publicDesktopRelease && ((process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false' && !privateDesktopSigning) ||
      process.env.SKIP_CODE_SIGNING === '1')) {
    throw new Error('Public Mac Desktop releases require Developer ID signing');
  }

  if ((process.env.CSC_IDENTITY_AUTO_DISCOVERY !== 'false' || privateDesktopSigning) &&
      process.env.SKIP_CODE_SIGNING !== '1') {
    const appPath = path.join(appOutDir, `${context.packager.appInfo.productFilename}.app`);
    const { sealMacNativeProvenance } = require('./utils/seal-mac-native-provenance');
    try {
      const sign = privateDesktopSigning ? require('../../../scripts/deploy/macos-signing-native.cjs').signMacCode : undefined;
      require('../../../scripts/deploy/release-timings.cjs').measureSync('native-provenance-sign', () =>
        sealMacNativeProvenance(appPath, path.join(__dirname, '..', 'entitlements.mac.plist'), signingKeychain, sign));
    } catch {
      throw new Error('Native signing provenance failed');
    }
  }

  // Desktop is installed by the CLI, which macOS does not quarantine, so
  // Gatekeeper never asks for a ticket. Signing keeps TCC permissions stable.
  if (publicDesktopRelease) {
    verifyDesktopSignature(path.join(appOutDir, `${context.packager.appInfo.productFilename}.app`));
    log('Signed Desktop release; notarization is not used for CLI installs');
    return;
  }

  // Skip if explicitly disabled
  if (process.env.APPLE_SKIP_NOTARIZE === '1') {
    log('⏭️  Skipping notarization (APPLE_SKIP_NOTARIZE=1)');
    return;
  }

  // Skip if code signing is disabled (local testing)
  if (process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false' && !privateDesktopSigning) {
    log('⏭️  Skipping notarization (CSC_IDENTITY_AUTO_DISCOVERY=false)');
    return;
  }

  const appPath = path.join(appOutDir, `${context.packager.appInfo.productFilename}.app`);
  await require('../../../scripts/deploy/release-timings.cjs').measure('app-notarize', () => notarizeArtifact(appPath));
  if (publicDesktopRelease) validateNotarizedArtifact(appPath, 'execute');
  // Notary waits can outlast the signing keychain's existing auto-lock timeout.
  // Refresh once before electron-builder proceeds to final artifact signing.
  try {
    require('./utils/managed-macos-signing-keychain').prepareManagedMacSigningKeychain({ log: () => {}, warn: () => {} });
  } catch {
    throw new Error('Managed macOS signing keychain refresh failed after notarization; final artifact signing has not started.');
  }
};

function readDesktopNotarizationCredentials() {
  const { readOperatorFile } = require('../../../scripts/deploy/pipeline-operator-config.cjs');
  const directory = path.join(os.homedir(), '.aglit-ai/pipelines/operator-credentials');
  const file = path.join(directory, 'desktop-notarization.env');
  const options = { bound: true, maximumBytes: 8192 };
  const bytes = readOperatorFile(file, options);
  if (!bytes) throw new Error('Private Desktop notarization env file is missing');
  const values = parseEnv(bytes.toString('utf8'));
  const { APPLE_NOTARY_KEY_PATH: appleApiKey, APPLE_NOTARY_KEY_ID: appleApiKeyId,
    APPLE_NOTARY_ISSUER_ID: appleApiIssuer } = values;
  if (Object.keys(values).length !== 3 || !/^[A-Z0-9]{10}$/.test(appleApiKeyId ?? '') ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(appleApiIssuer ?? '') ||
      !path.isAbsolute(appleApiKey ?? '') || path.normalize(appleApiKey) !== appleApiKey ||
      !appleApiKey.startsWith(directory + path.sep) ||
      path.basename(appleApiKey) !== 'AuthKey_' + appleApiKeyId + '.p8') {
    throw new Error('Invalid private Desktop notarization env file');
  }
  const key = readOperatorFile(appleApiKey, options);
  if (!key?.length) throw new Error('Private Desktop notarization key is missing');
  key.fill(0);
  return { appleApiKey, appleApiKeyId, appleApiIssuer };
}

function withNotarizationCredentials(run) {
  const { withAppleNotaryCredentials } = require('../../../scripts/deploy/apple-notary-credential.cjs');
  return withAppleNotaryCredentials('aglit-desktop-notarization', readDesktopNotarizationCredentials, run);
}
exports.withNotarizationCredentials = withNotarizationCredentials;

function notarizeArtifact(appPath) {
  return withNotarizationCredentials(credentials => submitNotarization(appPath, credentials));
}

async function submitNotarization(appPath, credentials) {
  let notarize;
  try {
    const importResult = await import('@electron/notarize');
    notarize = importResult.notarize ?? importResult.default?.notarize ?? importResult.default;
  } catch {
    throw new Error('Notarization helper unavailable');
  }
  if (typeof notarize !== 'function') {
    throw new Error('Notarization helper unavailable');
  }

  startTimer('notarization');
  log('🔐 Starting notarization...');
  log(`   App: ${appPath}`);
  log('   Tool: notarytool');

  // Clean up any stray .cstemp files left by codesign
  startTimer('notarization cleanup');
  log('🧹 Cleaning up temporary codesign files...');
  try {
    const { execFileSync } = require('child_process');
    execFileSync('find', [appPath, '-name', '*.cstemp', '-delete'], { stdio: 'pipe' });
    log('✅ Cleanup completed');
  } catch (error) {
    warn('⚠️  Cleanup skipped (no temp files found)');
  }
  endTimer('notarization cleanup');

  const maxRetries = Number(process.env.AGLIT_NOTARIZE_RETRIES || '3');
  const retryDelayMs = Number(process.env.AGLIT_NOTARIZE_RETRY_DELAY_MS || '30000');

  const isTimeoutError = error => {
    const message = String(error?.message || error);
    return (
      message.includes('timed out') ||
      message.includes('NSURLErrorDomain Code=-1001') ||
      message.includes('HTTPError(statusCode: nil') ||
      message.includes('The request timed out')
    );
  };

  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    try {
      startTimer(`notarization attempt ${attempt}`);
      await notarize({
        appPath,
        ...credentials,
        tool: 'notarytool',
      });

      endTimer(`notarization attempt ${attempt}`);
      log('✅ Notarization submitted and completed successfully!');
      endTimer('notarization');
      return;
    } catch (error) {
      endTimer(`notarization attempt ${attempt}`);
      // Check if it's a stapling error (stapling errors happen after successful notarization)
      const message = String(error?.message || '');
      if (message.includes('staple') && message.includes('code: 65')) {
        if (process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app') {
          throw new Error('Public Mac Desktop notarization ticket could not be stapled');
        }
        log('✅ Notarization completed successfully!');
        warn(
          '⚠️  Stapling failed (this is non-fatal). The app is notarized but the ticket needs to be stapled manually.'
        );
        log('   You can staple manually with:');
        log(`   xcrun stapler staple "${appPath}"`);
        log(
          '   Or wait a few minutes and the build system will staple automatically on next build.'
        );
        endTimer('notarization');
        // Don't throw - stapling failure is non-fatal
        return;
      }

      if (attempt < maxRetries && isTimeoutError(error)) {
        const delay = retryDelayMs * attempt;
        warn(
          `⚠️  Notarization timeout (attempt ${attempt}/${maxRetries}). Retrying in ${
            delay / 1000
          }s...`
        );
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }

      const agreementRequired =
        /\bHTTP(?:\s+status(?:\s+code)?)?\s*:?\s*403\b/i.test(message) &&
        /\brequired agreement (?:is missing|has expired)\b/i.test(message);
      const category = agreementRequired ? 'apple-developer-agreement-required' :
        isTimeoutError(error) ? 'timeout' :
        /Invalid|code signing/i.test(message) ? 'signing-rejected' : 'submission-failed';
      const failure = `Notarization failed (${category})` + (agreementRequired
        ? ': Resolve the required Apple Developer agreement for the configured notary team, verify notarytool history with the configured credentials, then retry.'
        : '');
      err(failure);
      throw new Error(failure);
    }
  }

  throw new Error('Notarization failed after all retry attempts.');
}

function verifyDesktopSignature(appPath) {
  const { spawnSync } = require('child_process');
  const requirement = '=anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"';
  const verified = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', requirement, appPath],
    { encoding: 'utf8', timeout: 300000, maxBuffer: 1024 * 1024 });
  if (verified.error || verified.status !== 0) throw new Error('Desktop Developer ID signature verification failed');
}

exports.notarizeDmg = async function notarizeDmg(dmgPath) {
  if (!path.isAbsolute(dmgPath) || path.extname(dmgPath) !== '.dmg') {
    throw new Error('Absolute Mac DMG required for notarization');
  }
  await require('../../../scripts/deploy/release-timings.cjs').measure('dmg-notarize', () => notarizeArtifact(dmgPath));
  validateNotarizedArtifact(dmgPath, 'open');
};

function validateNotarizedArtifact(artifactPath, type) {
  const { spawnSync } = require('child_process');
  const ticket = spawnSync('/usr/bin/xcrun', ['stapler', 'validate', artifactPath],
    { encoding: 'utf8', timeout: 120000, maxBuffer: 65536 });
  if (ticket.error || ticket.status !== 0) throw new Error('Mac notarization ticket validation failed');
  const args = ['--assess', '--type', type, '--verbose=2'];
  if (type === 'open') args.push('--context', 'context:primary-signature');
  args.push(artifactPath);
  const assessment = spawnSync('/usr/sbin/spctl', args,
    { encoding: 'utf8', timeout: 120000, maxBuffer: 65536 });
  if (assessment.error || assessment.status !== 0 ||
      !String(assessment.stderr || '').split(/\r?\n/).some(line => line.trim() === 'source=Notarized Developer ID')) {
    throw new Error('Mac Gatekeeper notarization admission failed');
  }
}
