#!/usr/bin/env node
/**
 * Scan web build artifacts (dist folders) for credential leaks.
 *
 * Goals:
 * - Fail if any .env* files are present in the deployable output.
 * - Fail if any known high-risk env keys or secret-like tokens are present in built files.
 * - Never print secret values (only file paths + rule names).
 *
 * Usage (from packages/web-app):
 *   node ../../scripts/deploy/security-scan-web.js
 *   node ../../scripts/deploy/security-scan-web.js --dirs dist,dist-app,dist-store
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_DIRS = ['dist', 'dist-app', 'dist-store'];

const FORBIDDEN_FILENAMES = new Set([
  '.env',
  '.env.development',
  '.env.production',
  '.env.local',
  '.env.shared',
  '.npmrc',
  '.pypirc',
  // Common local credential files
  'google-play-key.json',
  'credentials.json',
  'oauth-tokens.json',
]);

const FORBIDDEN_BASENAME_PREFIXES = ['.env.'];

const FORBIDDEN_EXTENSIONS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.mobileprovision',
  '.cer',
  '.crt',
  '.csr',
]);

// Key-name based checks (applies when these names appear in bundled text).
const HIGH_RISK_KEYS = [
  'AGLIT_SPARKLE_PRIVATE_KEY',
  'SPARKLE_PRIVATE_KEY',
  'APPLE_APP_SPECIFIC_PASSWORD',
  'GOOGLE_CLIENT_SECRET',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'AWS_SECRET_ACCESS_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
];

// Value-pattern checks (heuristics). These are intentionally conservative.
const SECRET_VALUE_PATTERNS = [
  { name: 'stripe_secret_key', regex: /\bsk_(live|test)_[0-9A-Za-z]{16,}\b/g },
  { name: 'github_token_ghp', regex: /\bghp_[A-Za-z0-9]{36}\b/g },
  { name: 'github_token_pat', regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { name: 'google_api_key', regex: /\bAIza[0-9A-Za-z\-_]{30,}\b/g },
];

const TEXT_EXTENSIONS = new Set([
  '.html',
  '.css',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.map',
  '.txt',
  '.yml',
  '.yaml',
  '.xml',
  '.svg',
]);

const MAX_TEXT_BYTES = 5 * 1024 * 1024; // 5MB per file (avoid huge scans)

function parseArgs(argv) {
  const args = { dirs: [...DEFAULT_DIRS], skipKeyNames: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dirs') {
      const raw = argv[i + 1] || '';
      i++;
      args.dirs = raw
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      continue;
    }
    if (a === '--skip-key-names') {
      args.skipKeyNames = true;
      continue;
    }
    if (a === '--help' || a === '-h') {
      args.help = true;
      continue;
    }
  }
  return args;
}

function isProbablyTextFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (TEXT_EXTENSIONS.has(ext)) return true;
  // Cloudflare Pages special files like _headers/_routes.json
  const base = path.basename(filePath);
  if (base === '_headers' || base === '_redirects' || base === '_routes.json') return true;
  return false;
}

function shouldFlagFileName(baseName) {
  if (FORBIDDEN_FILENAMES.has(baseName)) return true;
  for (const prefix of FORBIDDEN_BASENAME_PREFIXES) {
    if (baseName.startsWith(prefix)) return true;
  }
  return false;
}

function walk(dir) {
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        out.push(full);
      }
    }
  }
  return out;
}

function scanTextContent(content, { filePath }) {
  const findings = [];

  // Key-name checks are useful for web bundles where env keys should not be present,
  // but can be noisy for server bundles that legitimately reference env binding names.
  if (!scanTextContent.skipKeyNames) {
    for (const key of HIGH_RISK_KEYS) {
      if (content.includes(key)) {
        findings.push({ type: 'high_risk_key_name', name: key, filePath });
      }
    }
  }

  for (const pattern of SECRET_VALUE_PATTERNS) {
    if (pattern.regex.test(content)) {
      findings.push({ type: 'secret_value_pattern', name: pattern.name, filePath });
      // Reset global regex state for safety
      pattern.regex.lastIndex = 0;
    }
  }

  return findings;
}

function scanDir(rootDir) {
  const absRoot = path.resolve(process.cwd(), rootDir);
  if (!fs.existsSync(absRoot)) {
    return { rootDir, absRoot, skipped: true, files: 0, findings: [] };
  }

  const files = walk(absRoot);
  const findings = [];

  for (const filePath of files) {
    const base = path.basename(filePath);

    if (shouldFlagFileName(base)) {
      findings.push({ type: 'forbidden_filename', name: base, filePath });
    }

    const ext = path.extname(base).toLowerCase();
    if (FORBIDDEN_EXTENSIONS.has(ext)) {
      findings.push({ type: 'forbidden_extension', name: ext, filePath });
    }

    if (!isProbablyTextFile(filePath)) {
      continue;
    }

    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }
    if (stat.size > MAX_TEXT_BYTES) {
      continue;
    }

    let content;
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }

    findings.push(...scanTextContent(content, { filePath }));
  }

  return { rootDir, absRoot, skipped: false, files: files.length, findings };
}

function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    console.log(
      'Usage: node ../../scripts/deploy/security-scan-web.js [--dirs dist,dist-app,...] [--skip-key-names]'
    );
    process.exit(0);
  }

  // Pass CLI option into the scanner without changing its signature.
  scanTextContent.skipKeyNames = !!args.skipKeyNames;

  const results = args.dirs.map(scanDir);
  const allFindings = results.flatMap(r => r.findings);

  for (const r of results) {
    if (r.skipped) {
      console.log(`[web-security-scan] skipped missing dir: ${r.rootDir} (${r.absRoot})`);
    } else {
      console.log(`[web-security-scan] scanned ${r.rootDir}: ${r.files} files`);
    }
  }

  if (allFindings.length > 0) {
    console.error('[web-security-scan] FAIL: potential credential leak detected');
    // Print only rule names + paths; never print matched secret values.
    for (const finding of allFindings) {
      console.error(`- ${finding.type}:${finding.name} in ${finding.filePath}`);
    }
    process.exit(1);
  }

  console.log('[web-security-scan] PASS: no credential leaks detected');
}

if (require.main === module) {
  main();
}
