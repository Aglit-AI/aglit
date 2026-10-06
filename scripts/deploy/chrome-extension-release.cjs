#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const EXTENSION_ID = 'bbobmchijgohbkajmidhccpdgmdfinno';
const PUBLISHER_ID = '7767c08c-ee13-44ac-b013-7a20d8f9511b';
// Ship browser code only, never test fixtures, documentation, or the Node native host.
const FILES = [
  'manifest.json',
  'background.js',
  'native-host-profile.js',
  'credential-autofill.js',
  'generated-app-password.js',
  'content-script.js',
  'popup.html',
  'popup.js',
  'popup.css',
  'offscreen.html',
  'offscreen.js',
  'managed-update.html',
  'managed-update.js',
  'icons/icon-16x16.png',
  'icons/icon-32x32.png',
  'icons/icon-48x48.png',
  'icons/icon-128x128.png',
];

function versionParts(version) {
  if (typeof version !== 'string' || !/^\d+(\.\d+){0,3}$/.test(version)) {
    throw new Error(`Invalid Chrome manifest version: ${version}`);
  }
  const parts = version.split('.').map(Number);
  if (
    parts.some((part, index) => part > 65535 || String(part) !== version.split('.')[index]) ||
    parts.every(part => part === 0)
  ) {
    throw new Error(`Invalid Chrome manifest version: ${version}`);
  }
  return [...parts, ...Array(4 - parts.length).fill(0)];
}

function compareVersions(a, b) {
  const left = versionParts(a);
  const right = versionParts(b);
  for (let i = 0; i < 4; i++) {
    if (left[i] !== right[i]) return Math.sign(left[i] - right[i]);
  }
  return 0;
}

function preparePackage(
  root = ROOT,
  outputDir = path.join(root, '.deploy-state/chrome-extension')
) {
  const source = path.join(root, 'packages/chrome-extension');
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
  versionParts(manifest.version);
  if (manifest.manifest_version !== 3)
    throw new Error('Store release requires a Manifest V3 extension.');
  // The Store signs the existing item. Local/unpacked identity and update routes must not ship.
  delete manifest.key;
  delete manifest.update_url;
  const required = [
    manifest.background?.service_worker,
    manifest.action?.default_popup,
    ...Object.values(manifest.icons || {}),
    ...(manifest.content_scripts || []).flatMap(script => [
      ...(script.js || []),
      ...(script.css || []),
    ]),
    ...(manifest.web_accessible_resources || []).flatMap(resource => resource.resources || []),
  ];
  for (const file of required) {
    if (!FILES.includes(file))
      throw new Error(`Manifest resource missing from release allowlist: ${file}`);
  }
  const AdmZip = require('adm-zip');
  const zip = new AdmZip();
  for (const file of FILES) {
    const sourcePath = path.join(source, file);
    if (!fs.lstatSync(sourcePath).isFile()) throw new Error(`Not a regular release file: ${file}`);
    zip.addFile(
      file,
      file === 'manifest.json'
        ? Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)
        : fs.readFileSync(sourcePath)
    );
  }
  fs.mkdirSync(outputDir, { recursive: true });
  const zipPath = path.join(outputDir, `aglit-ai-chrome-extension-v${manifest.version}.zip`);
  zip.writeZip(zipPath);
  const check = new AdmZip(zipPath);
  const entries = check
    .getEntries()
    .filter(entry => !entry.isDirectory)
    .map(entry => entry.entryName);
  if (
    entries.length !== FILES.length ||
    entries.some(file => !FILES.includes(file)) ||
    JSON.parse(check.readAsText('manifest.json')).version !== manifest.version ||
    !check.test()
  ) {
    throw new Error('Release ZIP failed integrity validation.');
  }
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
  return { version: manifest.version, zipPath, sha256, files: entries };
}

function loadCredentials(root = ROOT, env = process.env) {
  const result = { ...env };
  for (const name of ['.chrome-webstore-credentials', '.env.local']) {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) continue;
    // Parse the setup script's simple env format; never execute a credentials file as shell code.
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^(?:export\s+)?(CHROME_[A-Z0-9_]+)=(.*)$/);
      if (!match || result[match[1]]) continue;
      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      )
        value = value.slice(1, -1);
      result[match[1]] = value;
    }
  }
  if (result.CHROME_EXTENSION_ID && result.CHROME_EXTENSION_ID !== EXTENSION_ID) {
    throw new Error('CHROME_EXTENSION_ID differs from the existing Aglit Store listing.');
  }
  return result;
}

class StoreClient {
  constructor(
    credentials,
    { fetchImpl = fetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}
  ) {
    this.credentials = credentials;
    this.fetch = fetchImpl;
    this.sleep = sleep;
    this.token = credentials.CHROME_ACCESS_TOKEN;
    this.item = `publishers/${credentials.CHROME_PUBLISHER_ID || PUBLISHER_ID}/items/${EXTENSION_ID}`;
    if (!/^[a-zA-Z0-9_-]+$/.test(credentials.CHROME_PUBLISHER_ID || PUBLISHER_ID)) {
      throw new Error('Invalid CHROME_PUBLISHER_ID.');
    }
  }

  async request(url, init = {}) {
    const response = await this.fetch(url, {
      ...init,
      signal: AbortSignal.timeout(120000),
      redirect: 'error',
    });
    let body;
    try {
      body = await response.json();
    } catch {
      throw new Error(`Store returned non-JSON (HTTP ${response.status}).`);
    }
    if (!response.ok || body.error) {
      // Include machine-readable codes only: response text may contain credentials.
      const code =
        typeof body.error === 'string'
          ? body.error
          : body.error?.status || body.error?.code || 'UNKNOWN';
      throw new Error(
        `Store request failed (HTTP ${response.status}, ${code}). Check account access and the developer dashboard.`
      );
    }
    return body;
  }

  async authenticate() {
    if (this.token) return;
    const c = this.credentials;
    if (c.CHROME_SERVICE_ACCOUNT_JSON_BASE64) {
      let assertion;
      try {
        const account = JSON.parse(
          Buffer.from(c.CHROME_SERVICE_ACCOUNT_JSON_BASE64, 'base64').toString('utf8')
        );
        if (
          account.type !== 'service_account' ||
          !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(account.client_email) ||
          account.token_uri !== 'https://oauth2.googleapis.com/token'
        )
          throw new Error('Invalid service account');
        const issuedAt = Math.floor(Date.now() / 1000);
        const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
        const unsigned = `${encode({ alg: 'RS256', typ: 'JWT', kid: account.private_key_id })}.${encode(
          {
            iss: account.client_email,
            scope: 'https://www.googleapis.com/auth/chromewebstore',
            aud: 'https://oauth2.googleapis.com/token',
            iat: issuedAt,
            exp: issuedAt + 3600,
          }
        )}`;
        const key = crypto.createPrivateKey(account.private_key);
        if (key.asymmetricKeyType !== 'rsa') throw new Error('Expected RSA key');
        assertion = `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), key).toString('base64url')}`;
      } catch {
        // Never include credential JSON, key material, or the assertion in errors.
        throw new Error('Invalid Chrome Web Store service-account credentials.');
      }
      const response = await this.request('https://oauth2.googleapis.com/token', {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion,
        }),
      });
      if (!response.access_token)
        throw new Error('OAuth response did not contain an access token.');
      this.token = response.access_token;
      return;
    }
    if (!c.CHROME_CLIENT_ID || !c.CHROME_CLIENT_SECRET || !c.CHROME_REFRESH_TOKEN) {
      throw new Error(
        'Chrome Web Store credentials missing. Set CHROME_SERVICE_ACCOUNT_JSON_BASE64 in .env.local, configure .chrome-webstore-credentials with scripts/deploy/setup-chrome-webstore-api.sh, or provide CHROME_ACCESS_TOKEN.'
      );
    }
    const response = await this.request('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: c.CHROME_CLIENT_ID,
        client_secret: c.CHROME_CLIENT_SECRET,
        refresh_token: c.CHROME_REFRESH_TOKEN,
        grant_type: 'refresh_token',
      }),
    });
    if (!response.access_token) throw new Error('OAuth response did not contain an access token.');
    this.token = response.access_token;
  }

  async api(method, suffix, body, upload = false) {
    await this.authenticate();
    return this.request(
      `https://chromewebstore.googleapis.com/${upload ? 'upload/' : ''}v2/${this.item}:${suffix}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body ? { 'Content-Type': upload ? 'application/zip' : 'application/json' } : {}),
        },
        ...(body ? { body: upload ? body : JSON.stringify(body) } : {}),
      }
    );
  }

  status() {
    return this.api('GET', 'fetchStatus');
  }

  async upload(bundle) {
    const response = await this.api('POST', 'upload', fs.readFileSync(bundle.zipPath), true);
    let state = response.uploadState;
    if (response.crxVersion && response.crxVersion !== bundle.version)
      throw new Error('Uploaded Store version differs from release ZIP.');
    for (
      let attempt = 0;
      ['IN_PROGRESS', 'UPLOAD_IN_PROGRESS'].includes(state) && attempt < 24;
      attempt++
    ) {
      await this.sleep(5000);
      state = (await this.status()).lastAsyncUploadState;
    }
    if (state !== 'SUCCEEDED')
      throw new Error(
        `Store upload did not succeed: ${state || 'unknown'}. No submission was made.`
      );
  }
}

function revisionVersion(revision) {
  return revision?.distributionChannels?.[0]?.crxVersion;
}

async function release(client, bundle, { uploadOnly = false } = {}) {
  const before = await client.status();
  if (before.itemId !== EXTENSION_ID)
    throw new Error('Store returned a different or missing extension identity.');
  if (before.takenDown)
    throw new Error('Store item is taken down; resolve the dashboard policy issue first.');
  const published = revisionVersion(before.publishedItemRevisionStatus);
  const submitted = revisionVersion(before.submittedItemRevisionStatus);
  if (
    submitted === bundle.version &&
    ['PENDING_REVIEW', 'STAGED', 'PUBLISHED'].includes(before.submittedItemRevisionStatus.state)
  ) {
    return { result: 'already-submitted', version: bundle.version, status: before };
  }
  if (published === bundle.version)
    return { result: 'already-published', version: bundle.version, status: before };
  if (published && compareVersions(bundle.version, published) <= 0)
    throw new Error(
      `Release ${bundle.version} must be newer than published ${published}. Bump manifest.json first.`
    );
  if (
    before.submittedItemRevisionStatus &&
    ['PENDING_REVIEW', 'STAGED'].includes(before.submittedItemRevisionStatus.state)
  ) {
    throw new Error(
      `Another Store revision (${submitted || 'unknown version'}) is pending. No upload or cancellation was made.`
    );
  }
  await client.upload(bundle);
  if (uploadOnly)
    return { result: 'uploaded', version: bundle.version, status: await client.status() };
  const publish = await client.api('POST', 'publish', {
    publishType: 'DEFAULT_PUBLISH',
    skipReview: false,
  });
  if (!['PENDING_REVIEW', 'PUBLISHED'].includes(publish.state)) {
    throw new Error(
      `Unexpected submission state: ${publish.state || 'unknown'}. Check dashboard before retrying.`
    );
  }
  let status;
  for (let attempt = 0; attempt < 6; attempt++) {
    status = await client.status();
    const live =
      revisionVersion(status.publishedItemRevisionStatus) === bundle.version &&
      status.publishedItemRevisionStatus.state === 'PUBLISHED';
    const pending =
      revisionVersion(status.submittedItemRevisionStatus) === bundle.version &&
      status.submittedItemRevisionStatus.state === 'PENDING_REVIEW';
    if (live || pending) {
      return {
        result: live ? 'published' : 'submitted-for-review',
        version: bundle.version,
        publish,
        status,
      };
    }
    if (attempt < 5) await client.sleep(3000);
  }
  throw new Error(
    'Submission accepted but expected version is not yet visible in fetchStatus. Check dashboard before retrying.'
  );
}

async function main(args = process.argv.slice(2)) {
  const known = new Set([
    '--help',
    '--package-only',
    '--upload-only',
    '--publish',
    '--status',
    '--output-dir',
  ]);
  let outputDir;
  const modes = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!known.has(arg)) throw new Error(`Unknown argument: ${arg}`);
    if (arg === '--output-dir') {
      outputDir = args[++i];
      if (!outputDir || outputDir.startsWith('--'))
        throw new Error('--output-dir requires a directory.');
    } else modes.push(arg);
  }
  if (modes.includes('--help') || modes.length === 0) {
    console.log(
      'Usage: pnpm --filter @aglit-ai/chrome-extension run release -- --publish|--upload-only|--package-only|--status [--output-dir DIR]'
    );
    console.log(
      'Publish uploads current manifest version and submits for review with automatic publishing on approval.'
    );
    return;
  }
  if (modes.length !== 1) throw new Error('Choose exactly one release mode.');
  const client = modes[0] === '--package-only' ? null : new StoreClient(loadCredentials());
  if (modes[0] === '--status') {
    console.log(JSON.stringify(await client.status(), null, 2));
    return;
  }
  if (modes[0] !== '--package-only') {
    // Verify auth before running tests or preparing artifacts.
    await client.authenticate();
    const tests = spawnSync(
      process.execPath,
      [
        '--test',
        '--test-concurrency=1',
        ...[
          'background-url-pattern',
          'background-screenshot',
          'background-debugger-connection',
          'native-host-forwarding',
        ].map(name => `${name}.test.cjs`),
      ],
      { cwd: path.join(ROOT, 'packages/chrome-extension'), stdio: 'inherit' }
    );
    if (tests.status !== 0)
      throw new Error('Focused extension recovery checks failed; release stopped.');
  }
  const bundle = preparePackage(ROOT, outputDir ? path.resolve(outputDir) : undefined);
  console.log(JSON.stringify(bundle, null, 2));
  if (modes[0] === '--package-only') return;
  const result = await release(client, bundle, { uploadOnly: modes[0] === '--upload-only' });
  const receipt = {
    ...result,
    sha256: bundle.sha256,
    extensionId: EXTENSION_ID,
    at: new Date().toISOString(),
  };
  const receiptPath = path.join(path.dirname(bundle.zipPath), `release-${bundle.version}.json`);
  fs.writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
  console.log(JSON.stringify(receipt, null, 2));
  console.log(`Receipt: ${receiptPath}`);
  console.log(`Store: https://chromewebstore.google.com/detail/${EXTENSION_ID}`);
}

module.exports = {
  FILES,
  EXTENSION_ID,
  StoreClient,
  compareVersions,
  preparePackage,
  loadCredentials,
  release,
};
if (require.main === module)
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
