#!/usr/bin/env node

/**
 * Google Play track status checker.
 * Lists current releases (version codes + status) for a track or all tracks.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {operatorConfigurationRoots,readOperatorFile}=require('../../../scripts/deploy/pipeline-operator-config.cjs');
const operatorRoots=operatorConfigurationRoots({sourceRoot:path.resolve(__dirname,'../../..'),packagePath:'packages/mobile-app'});

const APP_JSON_PATH = path.join(__dirname, '..', 'app.json');

function loadEnvFile(envPath) {
  if (fs.existsSync(envPath)) {
    const envContent = readOperatorFile(envPath,{bound:operatorRoots.bound}).toString('utf8');
    envContent.split('\n').forEach(line => {
      const match = line.match(/^([^=:#]+)=(.*)$/);
      if (match) {
        const key = match[1].trim();
        const value = match[2].trim();
        if (!process.env[key]) {
          process.env[key] = value;
        }
      }
    });
  }
}

// Load env from root .env.development then mobile .env.local
loadEnvFile(path.join(operatorRoots.operatorRoot, '.env.development'));
loadEnvFile(path.join(operatorRoots.operatorPackageRoot, '.env.local'));

function log(message) {
  console.log(`[Play Status] ${message}`);
}

function error(message) {
  console.error(`[Play Status] ${message}`);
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

async function getGooglePlayAccessToken(serviceAccount) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = {
    iss: serviceAccount.client_email,
    scope: 'https://www.googleapis.com/auth/androidpublisher',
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
      `Google OAuth token request failed (${tokenResponse.status}): ${JSON.stringify(tokenPayload)}`
    );
  }

  return tokenPayload.access_token;
}

async function googlePlayRequest(url, token, options = {}) {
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

function run(command, options = {}) {
  try {
    return require('child_process').execSync(command, {
      stdio: options.silent ? 'pipe' : 'inherit',
      encoding: 'utf8',
      env: process.env,
    });
  } catch {
    return null;
  }
}

function quoteShellArg(value) {
  const stringValue = String(value ?? '');
  if (process.platform === 'win32') {
    return `"${stringValue.replace(/"/g, '""')}"`;
  }
  return `'${stringValue.replace(/'/g, `'\"'\"'`)}'`;
}

function getGcloudAccessToken(scope) {
  const scopeArg = scope ? ` --scopes=${quoteShellArg(scope)}` : '';
  const token = run(`gcloud auth print-access-token${scopeArg}`, { silent: true });
  if (!token) return null;
  const trimmed = token.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveServiceAccountKeyPath() {
  const fromEnvPath = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH;
  if (fromEnvPath) {
    const keyPath = path.isAbsolute(fromEnvPath)
      ? fromEnvPath
      : path.resolve(operatorRoots.operatorPackageRoot, fromEnvPath);
    if (fs.existsSync(keyPath) && fs.statSync(keyPath).size > 0) return keyPath;
  }

  const fromEnvJson = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_JSON;
  if (fromEnvJson && fromEnvJson.trim().startsWith('{')) {
    const tmpPath = path.join(
      require('os').tmpdir(),
      `aglit-google-play-key-status-${Date.now()}.json`
    );
    fs.writeFileSync(tmpPath, fromEnvJson, { encoding: 'utf8', mode: 0o600 });
    return tmpPath;
  }

  return null;
}

function parseArgs() {
  const args = process.argv.slice(2);
  const trackIndex = args.findIndex(arg => arg === '--track');
  const trackInline = args.find(arg => arg.startsWith('--track='));
  const track = trackInline
    ? trackInline.split('=')[1]
    : trackIndex !== -1
      ? args[trackIndex + 1]
      : null;
  const json = args.includes('--json');
  return { track, json };
}

function formatRelease(release) {
  const versionCodes = Array.isArray(release.versionCodes)
    ? release.versionCodes.join(', ')
    : 'n/a';
  const status = release.status || 'unknown';
  const name = release.name || 'unnamed';
  const userFraction =
    typeof release.userFraction === 'number' ? ` (${release.userFraction * 100}%)` : '';
  return `- ${name} | status=${status}${userFraction} | versionCodes=[${versionCodes}]`;
}

async function main() {
  if (typeof fetch !== 'function') {
    error('Global fetch is not available. Use Node 18+.');
    process.exit(1);
  }

  const packageName = getAndroidPackageName();
  if (!packageName) {
    error('Android package name not found in app.json (expo.android.package).');
    process.exit(1);
  }

  let accessToken = process.env.GOOGLE_PLAY_ACCESS_TOKEN || null;
  let operatorAccount;
  if(operatorRoots.bound){
    const configuredPath=process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH;
    const inline=process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_JSON;
    if(configuredPath)operatorAccount=JSON.parse(readOperatorFile(path.isAbsolute(configuredPath)?configuredPath:path.resolve(operatorRoots.operatorPackageRoot,configuredPath),{bound:true,optional:false,maximumBytes:1048576}).toString('utf8'));
    else if(inline){if(Buffer.byteLength(inline)>1048576)throw Error('Bounded Google Play account required');operatorAccount=JSON.parse(inline);}
  }
  const keyPath = operatorRoots.bound ? null : resolveServiceAccountKeyPath();
  if (keyPath || operatorAccount) {
    const serviceAccount = operatorAccount || JSON.parse(fs.readFileSync(keyPath, 'utf8'));
    if (!serviceAccount.client_email || !serviceAccount.private_key) {
      error('Service account JSON missing client_email or private_key.');
      process.exit(1);
    }
    accessToken = await getGooglePlayAccessToken(serviceAccount);
  }

  if (!accessToken) {
    accessToken = getGcloudAccessToken('https://www.googleapis.com/auth/androidpublisher');
    if (accessToken) {
      log('Using gcloud access token.');
    }
  }

  if (!accessToken) {
    error(
      'No Google Play auth available. Set GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH, GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_JSON, GOOGLE_PLAY_ACCESS_TOKEN, or configure gcloud access.'
    );
    process.exit(1);
  }

  const { track, json } = parseArgs();
  const baseUrl = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${packageName}`;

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

  try {
    const tracks = track
      ? await googlePlayRequest(`${baseUrl}/edits/${editId}/tracks/${track}`, accessToken)
      : await googlePlayRequest(`${baseUrl}/edits/${editId}/tracks`, accessToken);

    if (json) {
      console.log(JSON.stringify(tracks, null, 2));
      return;
    }

    if (track) {
      log(`Track: ${track}`);
      const releases = tracks.releases || [];
      if (!releases.length) {
        log('No releases found for this track.');
      } else {
        releases.forEach(release => console.log(formatRelease(release)));
      }
      return;
    }

    const trackList = Array.isArray(tracks.tracks) ? tracks.tracks : [];
    if (!trackList.length) {
      log('No tracks returned.');
      return;
    }

    trackList.forEach(trackEntry => {
      log(`Track: ${trackEntry.track}`);
      const releases = trackEntry.releases || [];
      if (!releases.length) {
        log('No releases found for this track.');
        return;
      }
      releases.forEach(release => console.log(formatRelease(release)));
    });
  } finally {
    try {
      await googlePlayRequest(`${baseUrl}/edits/${editId}`, accessToken, { method: 'DELETE' });
    } catch (cleanupError) {
      // Ignore cleanup errors; edit will expire automatically.
    }
  }
}

main().catch(err => {
  error(err.message || String(err));
  process.exit(1);
});
