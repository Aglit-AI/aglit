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
const { execSync } = require('child_process');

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

function listZipEntries(zipPath) {
  // unzip -Z1 prints one entry per line.
  const out = execSync(`unzip -Z1 ${JSON.stringify(zipPath)}`, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 50 * 1024 * 1024,
  });
  return out
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean);
}

function readZipEntryText(zipPath, entryName) {
  // Only attempt for likely-text files; limit output size.
  if (!isProbablyText(entryName)) return null;
  try {
    const out = execSync(`unzip -p ${JSON.stringify(zipPath)} ${JSON.stringify(entryName)}`, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: MAX_TEXT_BYTES + 1024 * 1024, // small headroom
    });
    if (!out) return '';
    return out.length > MAX_TEXT_BYTES ? out.slice(0, MAX_TEXT_BYTES) : out;
  } catch {
    return null;
  }
}

function scanText(content, fileLabel) {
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
  const findings = [];
  const entries = listZipEntries(zipPath);

  for (const entry of entries) {
    if (entry.endsWith('/')) continue;
    const base = entry.split('/').pop() || entry;

    if (shouldFlagFileName(base)) {
      findings.push({ type: 'forbidden_filename', name: base, file: `${zipPath}:${entry}` });
      continue;
    }

    const ext = path.extname(base).toLowerCase();
    if (FORBIDDEN_EXTENSIONS.has(ext)) {
      // Allow the standard embedded provisioning profile inside iOS IPAs.
      if (!(ext === '.mobileprovision' && base === 'embedded.mobileprovision')) {
        findings.push({ type: 'forbidden_extension', name: ext, file: `${zipPath}:${entry}` });
        continue;
      }
    }

    const text = readZipEntryText(zipPath, entry);
    if (text != null) {
      findings.push(...scanText(text, `${zipPath}:${entry}`));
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
