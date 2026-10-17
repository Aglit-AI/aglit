/**
 * Windows Code Signing with GCP Cloud KMS
 *
 * Uses Google Cloud KMS CNG provider with SignTool for Authenticode signing.
 * This script is called by electron-builder during the packaging process.
 *
 * Required environment variables:
 *   GCP_KMS_KEY_URI - Full key path: projects/{project}/locations/{location}/keyRings/{ring}/cryptoKeys/{key}/cryptoKeyVersions/{version}
 *   GCP_SIGNING_CERT_PATH - Path to the CA-issued certificate (.cer or .pem)
 *
 * Optional:
 *   SIGNTOOL_PATH - Custom path to signtool.exe (defaults to Windows SDK location)
 *   TIMESTAMP_SERVER - RFC 3161 timestamp server URL (defaults to DigiCert)
 */

const { execSync, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

// Default timestamp server (DigiCert)
const DEFAULT_TIMESTAMP_SERVER = 'http://timestamp.digicert.com';

// Common SignTool locations
const SIGNTOOL_PATHS = [
  'C:\\Program Files (x86)\\Windows Kits\\10\\bin\\10.0.22621.0\\x64\\signtool.exe',
  'C:\\Program Files (x86)\\Windows Kits\\10\\bin\\10.0.22000.0\\x64\\signtool.exe',
  'C:\\Program Files (x86)\\Windows Kits\\10\\bin\\10.0.19041.0\\x64\\signtool.exe',
  'C:\\Program Files (x86)\\Windows Kits\\10\\bin\\10.0.18362.0\\x64\\signtool.exe',
  'C:\\Program Files (x86)\\Windows Kits\\10\\App Certification Kit\\signtool.exe',
];

function findSignTool() {
  if (process.env.SIGNTOOL_PATH) {
    if (fs.existsSync(process.env.SIGNTOOL_PATH)) {
      return process.env.SIGNTOOL_PATH;
    }
    console.warn(`SIGNTOOL_PATH set but not found: ${process.env.SIGNTOOL_PATH}`);
  }

  for (const p of SIGNTOOL_PATHS) {
    if (fs.existsSync(p)) {
      return p;
    }
  }

  // Try to find via where command
  try {
    const result = execSync('where signtool.exe', { encoding: 'utf8' });
    const firstPath = result.split('\n')[0].trim();
    if (firstPath && fs.existsSync(firstPath)) {
      return firstPath;
    }
  } catch {
    // Not in PATH
  }

  return null;
}

function validateGcpConfig() {
  const keyUri = process.env.GCP_KMS_KEY_URI;
  const certPath = process.env.GCP_SIGNING_CERT_PATH;

  if (!keyUri) {
    throw new Error(
      'GCP_KMS_KEY_URI environment variable is required.\n' +
        'Format: projects/{project}/locations/{location}/keyRings/{ring}/cryptoKeys/{key}/cryptoKeyVersions/{version}'
    );
  }

  if (!certPath) {
    throw new Error(
      'GCP_SIGNING_CERT_PATH environment variable is required.\n' +
        'This should point to your CA-issued code signing certificate (.cer or .pem)'
    );
  }

  if (!fs.existsSync(certPath)) {
    throw new Error(`Certificate file not found: ${certPath}`);
  }

  // Validate key URI format
  const keyUriPattern =
    /^projects\/[^/]+\/locations\/[^/]+\/keyRings\/[^/]+\/cryptoKeys\/[^/]+\/cryptoKeyVersions\/\d+$/;
  if (!keyUriPattern.test(keyUri)) {
    throw new Error(
      `Invalid GCP_KMS_KEY_URI format: ${keyUri}\n` +
        'Expected: projects/{project}/locations/{location}/keyRings/{ring}/cryptoKeys/{key}/cryptoKeyVersions/{version}'
    );
  }

  return { keyUri, certPath };
}

/**
 * Sign a Windows executable using GCP Cloud KMS
 * @param {Object} configuration - electron-builder sign configuration
 * @param {string} configuration.path - Path to the file to sign
 * @param {string} configuration.hash - Hash algorithm (sha256, sha1, etc.)
 */
async function sign(configuration) {
  const filePath = configuration.path;
  const hash = configuration.hash || 'sha256';

  console.log(`\n[GCP Sign] Signing: ${path.basename(filePath)}`);

  // Check if GCP signing is configured
  if (!process.env.GCP_KMS_KEY_URI) {
    // Fall back to standard signing if GCP not configured
    if (process.env.WIN_CERT_SUBJECT || process.env.WIN_CERT_SHA1) {
      console.log('[GCP Sign] GCP not configured, falling back to local certificate store');
      return; // Let electron-builder handle it with built-in signing
    }
    console.log('[GCP Sign] No signing configuration found, skipping');
    return;
  }

  const signtool = findSignTool();
  if (!signtool) {
    throw new Error(
      'signtool.exe not found. Please install Windows SDK:\n' +
        'https://developer.microsoft.com/en-us/windows/downloads/windows-sdk/'
    );
  }

  const { keyUri, certPath } = validateGcpConfig();
  const timestampServer = process.env.TIMESTAMP_SERVER || DEFAULT_TIMESTAMP_SERVER;

  // Build SignTool arguments
  const args = [
    'sign',
    '/v', // Verbose
    '/debug', // Debug output
    '/fd',
    hash, // File digest algorithm
    '/tr',
    timestampServer, // RFC 3161 timestamp server
    '/td',
    hash, // Timestamp digest algorithm
    '/f',
    certPath, // Certificate file
    '/csp',
    'Google Cloud KMS Provider', // CNG provider
    '/kc',
    keyUri, // Key container (GCP key URI)
    filePath, // File to sign
  ];

  console.log(`[GCP Sign] Using SignTool: ${signtool}`);
  console.log(`[GCP Sign] Key: ${keyUri.split('/').slice(-3).join('/')}`);

  return require('../../../scripts/deploy/release-timings.cjs').measure('windows-sign',()=>new Promise((resolve, reject) => {
    const proc = spawn(signtool, args, {
      stdio: 'pipe',
      shell: false,
    });

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', data => {
      stdout += data.toString();
    });

    proc.stderr.on('data', data => {
      stderr += data.toString();
    });

    proc.on('close', code => {
      if (code === 0) {
        console.log(`[GCP Sign] Successfully signed: ${path.basename(filePath)}`);
        resolve();
      } else {
        console.error('[GCP Sign] SignTool output:', stdout);
        console.error('[GCP Sign] SignTool errors:', stderr);
        reject(
          new Error(
            `SignTool failed with exit code ${code}.\n` +
              'Make sure:\n' +
              '1. Google Cloud KMS CNG Provider is installed\n' +
              '2. You are authenticated with gcloud (run: gcloud auth application-default login)\n' +
              '3. Your GCP account has cloudkms.cryptoKeyVersions.useToSign permission'
          )
        );
      }
    });

    proc.on('error', err => {
      reject(new Error(`Failed to spawn SignTool: ${err.message}`));
    });
  }));
}

// Export for electron-builder
exports.default = sign;

// Also export for direct usage
module.exports = sign;
module.exports.default = sign;
