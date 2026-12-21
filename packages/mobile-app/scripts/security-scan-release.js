#!/usr/bin/env node
/**
 * Release Artifact Security Scan (mobile)
 *
 * Goal: fail fast if we are about to upload an artifact that accidentally
 * contains local credential files (google-play-key.json, .env*, etc.) or
 * obvious secret material (Stripe keys, webhook secrets, PEM headers, etc).
 *
 * This intentionally does NOT flag Google API keys (AIza...) because those can
 * legitimately appear in Firebase config and are not treated as secrets here.
 *
 * Usage:
 *   node scripts/security-scan-release.js --artifact /path/to/app-release.aab
 *   node scripts/security-scan-release.js --artifact /path/to/AglitAI.ipa
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

let AdmZip = null;
try {
  // Prefer a pure-JS zip reader to avoid depending on `unzip` (not present on Windows by default).
  // adm-zip is already used in the repo; it's sufficient for listing entries + reading small text files.
  // Note: This is a best-effort scan for obvious leaks; it intentionally limits text reads to MAX_TEXT_BYTES.
  // eslint-disable-next-line global-require
  AdmZip = require('adm-zip');
} catch {
  AdmZip = null;
}

const FORBIDDEN_BASENAMES = new Set([
  '.env',
  '.env.development',
  '.env.production',
  '.env.local',
  '.env.shared',
  'google-play-key.json',
  'credentials.json',
  'oauth-tokens.json',
  '.npmrc',
  '.pypirc',
]);

const FORBIDDEN_PREFIXES = ['.env.'];

const FORBIDDEN_EXTENSIONS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  // iOS IPAs commonly include Payload/<App>.app/embedded.mobileprovision.
  // We still want to catch accidental provisioning files, but allow the embedded one.
  '.mobileprovision',
  '.cer',
  '.crt',
  '.csr',
]);

const SECRET_VALUE_PATTERNS = [
  { name: 'stripe_secret_key', regex: /\bsk_(live|test)_[0-9A-Za-z]{16,}\b/g },
  { name: 'stripe_restricted_key', regex: /\brk_live_[0-9A-Za-z]{16,}\b/g },
  { name: 'stripe_webhook_secret', regex: /\bwhsec_[0-9A-Za-z]{16,}\b/g },
  { name: 'pem_private_key_header', regex: /-----BEGIN (?:RSA )?PRIVATE KEY-----/g },
  // GCP service account material (should never appear in shipped artifacts)
  { name: 'gcp_sa_private_key_field', regex: /"private_key"\s*:\s*"\s*-----BEGIN /g },
  {
    name: 'gcp_sa_client_email_field',
    regex: /"client_email"\s*:\s*"[^\"]+@[^"]+\.iam\.gserviceaccount\.com"/g,
  },
];

const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.json',
  '.xml',
  '.yml',
  '.yaml',
  '.plist',
  '.strings',
  '.js',
  '.mjs',
  '.cjs',
  '.map',
  '.html',
  '.css',
]);

const MAX_TEXT_BYTES = 5 * 1024 * 1024;

function shouldFlagFileName(baseName) {
  if (!baseName) return false;
  if (FORBIDDEN_BASENAMES.has(baseName)) return true;
  for (const prefix of FORBIDDEN_PREFIXES) {
    if (baseName.startsWith(prefix)) return true;
  }
  return false;
}

function isProbablyText(entryName) {
  const ext = path.extname(entryName).toLowerCase();
  return TEXT_EXTENSIONS.has(ext);
}

function certificateOnlyPem(bytes) {
  const text = bytes.toString('utf8');
  const expression = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
  const blocks = [...text.matchAll(expression)];
  if (!blocks.length || blocks.length > 512) return false;
  const lines = value => value.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  let offset = 0;
  try {
    for (const block of blocks) {
      const certificate = new crypto.X509Certificate(block[0]);
      const metadata = lines(text.slice(offset, block.index));
      if (metadata.length) {
        const subjectNames = certificate.subject.split('\n').filter(line => /^(CN|OU)=/.test(line)).map(line => line.slice(line.indexOf('=') + 1).toLowerCase());
        if (metadata.length !== 2 || !subjectNames.includes(metadata[0].toLowerCase()) || metadata[1] !== '='.repeat(metadata[0].length)) return false;
      }
      offset = block.index + block[0].length;
    }
    return lines(text.slice(offset)).length === 0;
  } catch { return false; }
}

// expo-updates 29.0.20 ships android/src/main/certificates/expo-root.pem.
// Pin the entire public file. Any change, including appended data, requires review.
function isExpoRootCertificate(entry) {
  if (entry.entryName !== 'assets/expo-root.pem' && entry.entryName !== 'base/assets/expo-root.pem') {
    return false;
  }
  if (entry.header?.size !== 1310) return false;
  const bytes = entry.getData();
  return bytes.length === entry.header.size &&
    crypto.createHash('sha256').update(bytes).digest('hex') ===
      '901e7b0da287ca154fc09d982d37769b09ee291255b239265b5b0a8b75165baa' &&
    certificateOnlyPem(bytes);
}

function publicNativeRuntimeProofs(entries) {
  const names = new Set([
    'assets/NativeComputer/usr/etc/tls/cert.pem',
    'assets/NativeComputer/usr/lib/node_modules/npm/docs/output/using-npm/config.html',
    'assets/NativeComputer/usr/lib/node_modules/npm/node_modules/@npmcli/config/lib/definitions/definitions.js',
  ]);
  const requests = [];
  for (const entry of entries) {
    if (!names.has(entry.entryName.replace(/^base\//, '')) || entry.isDirectory ||
        !Number.isSafeInteger(entry.header?.size) || entry.header.size < 1 || entry.header.size > MAX_TEXT_BYTES) continue;
    const bytes = entry.getData();
    if (bytes.length !== entry.header.size) continue;
    requests.push({member:entry.entryName,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')});
  }
  if (!requests.length) return {};
  try {
    return JSON.parse(execFileSync('python3', [path.resolve(__dirname, '../../..', 'scripts/deploy/public_android_runtime_provenance.py')],
      {input:JSON.stringify(requests),encoding:'utf8',timeout:30000,maxBuffer:65536,stdio:['pipe','pipe','pipe']}));
  } catch { return {}; } // Missing provenance never grants an exception.
}

function scanText(content, fileLabel, publicRole) {
  if (publicRole === 'npm-xxxx-example') content = content.replace(
    /-{5}BEGIN PRIVATE KEY-{5}(?:\\+n|\r?\n)XXXX(?:\\+n|\r?\n)XXXX(?:\\+n|\r?\n)-{5}END PRIVATE KEY-{5}/g, '');
  const findings = [];
  for (const pattern of SECRET_VALUE_PATTERNS) {
    if (pattern.regex.test(content)) {
      findings.push({ type: 'secret_value_pattern', name: pattern.name, file: fileLabel });
      pattern.regex.lastIndex = 0;
    }
  }
  return findings;
}

function scanZip(zipPath) {
  if (!AdmZip) {
    throw new Error(
      'Zip scanner dependency missing: adm-zip. Install dependencies (pnpm install) before deploying.'
    );
  }

  const findings = [];
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();
  const publicProofs = publicNativeRuntimeProofs(entries);

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const entryName = entry.entryName || '';
    const base = entryName.split('/').pop() || entryName;

    if (shouldFlagFileName(base)) {
      findings.push({ type: 'forbidden_filename', name: base, file: `${zipPath}:${entryName}` });
      continue;
    }

    const proof = publicProofs[entryName];
    const publicCertificate = isExpoRootCertificate(entry) ||
      (proof?.role === 'certificate-bundle' && certificateOnlyPem(entry.getData()));
    const ext = path.extname(base).toLowerCase();
    if (FORBIDDEN_EXTENSIONS.has(ext) && !publicCertificate) {
      // Allow the standard embedded provisioning profile inside iOS IPAs.
      if (!(ext === '.mobileprovision' && base === 'embedded.mobileprovision')) {
        findings.push({ type: 'forbidden_extension', name: ext, file: `${zipPath}:${entryName}` });
        continue;
      }
    }

    // Only attempt for likely-text files; keep the scan bounded (avoid huge memory usage).
    if (!isProbablyText(entryName) && !publicCertificate) continue;

    const declaredSize =
      entry.header && typeof entry.header.size === 'number' ? entry.header.size : null;
    if (declaredSize != null && declaredSize > MAX_TEXT_BYTES) {
      continue;
    }

    try {
      const data = entry.getData();
      if (!data || data.length === 0) continue;
      const text =
        data.length > MAX_TEXT_BYTES
          ? data.slice(0, MAX_TEXT_BYTES).toString('utf8')
          : data.toString('utf8');
      findings.push(...scanText(text, `${zipPath}:${entryName}`, proof?.role));
    } catch {
      // Ignore unreadable entries; the scan is best-effort.
    }
  }

  return findings;
}

function parseArgs(argv) {
  const args = { artifact: null, help: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--artifact') {
      args.artifact = argv[i + 1] || null;
      i++;
      continue;
    }
    if (a.startsWith('--artifact=')) {
      args.artifact = a.split('=').slice(1).join('=') || null;
      continue;
    }
    if (a === '--help' || a === '-h') {
      args.help = true;
      continue;
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.artifact) {
    console.log('Usage: node scripts/security-scan-release.js --artifact <path-to-ipa/aab/apk>');
    process.exit(args.help ? 0 : 2);
  }

  const artifactPath = path.resolve(process.cwd(), args.artifact);
  if (!fs.existsSync(artifactPath)) {
    console.error(`[mobile-security-scan] FAIL: artifact not found: ${artifactPath}`);
    process.exit(2);
  }

  // Zip-based artifacts (.ipa, .aab, .apk) are all zip containers.
  let findings = [];
  try {
    findings = scanZip(artifactPath);
  } catch (err) {
    console.error(`[mobile-security-scan] FAIL: unable to scan artifact: ${artifactPath}`);
    console.error(`[mobile-security-scan] error: ${err?.message || String(err)}`);
    process.exit(2);
  }

  if (findings.length > 0) {
    console.error('[mobile-security-scan] FAIL: potential credential leak detected');
    for (const f of findings) {
      console.error(`- ${f.type}:${f.name} in ${f.file}`);
    }
    process.exit(1);
  }

  console.log('[mobile-security-scan] PASS: no credential leaks detected');
}

if (require.main === module) {
  main();
}

module.exports = { scanZip };
