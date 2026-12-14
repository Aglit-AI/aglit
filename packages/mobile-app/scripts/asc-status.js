#!/usr/bin/env node

/**
 * App Store Connect status checker (App Store versions + builds).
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
  console.log(`[ASC Status] ${message}`);
}

function error(message) {
  console.error(`[ASC Status] ${message}`);
}

function base64UrlEncode(value) {
  return Buffer.from(value)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function getIosBundleId() {
  const appJson = JSON.parse(fs.readFileSync(APP_JSON_PATH, 'utf8'));
  return appJson?.expo?.ios?.bundleIdentifier || null;
}

function parseArgs() {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const buildsOnly = args.includes('--builds');
  const versionsOnly = args.includes('--versions');
  const betaGroupsOnly = args.includes('--beta-groups');
  const readOption = name => {
    const index = args.findIndex(arg => arg === `--${name}`);
    const inline = args.find(arg => arg.startsWith(`--${name}=`));
    if (inline) return inline.split('=')[1];
    if (index !== -1) return args[index + 1];
    return null;
  };
  const limitIndex = args.findIndex(arg => arg === '--limit');
  const limitInline = args.find(arg => arg.startsWith('--limit='));
  const limit = limitInline
    ? Number(limitInline.split('=')[1])
    : limitIndex !== -1
      ? Number(args[limitIndex + 1])
      : 10;
  const platform = readOption('platform');
  const appId = readOption('app-id');
  const version = readOption('version');
  const build = readOption('build');
  const explicitMode = buildsOnly || versionsOnly || betaGroupsOnly;
  const showBuilds = buildsOnly || !explicitMode;
  const showVersions = versionsOnly || !explicitMode;
  const showBetaGroups = betaGroupsOnly;
  return { json, showBuilds, showVersions, showBetaGroups, limit, platform, appId, version, build };
}

function readPrivateKey(keyPath) {
  const raw = readOperatorFile(keyPath,{bound:operatorRoots.bound,optional:false}).toString('utf8');
  return raw.trim();
}

function createJwt({ issuerId, keyId, privateKey }) {
  // Match the deployment client’s allowance for App Store Connect clock skew.
  const issuedAt = Math.floor(Date.now() / 1000) - 30;
  const header = { alg: 'ES256', kid: keyId, typ: 'JWT' };
  const payload = {
    iss: issuerId,
    exp: issuedAt + 20 * 60,
    aud: 'appstoreconnect-v1',
    iat: issuedAt,
  };
  const unsigned = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(
    JSON.stringify(payload)
  )}`;
  const signer = crypto.createSign('SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign({ key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `${unsigned}.${base64UrlEncode(signature)}`;
}

async function ascRequest(url, token, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });

  const contentType = response.headers.get('content-type') || '';
  const text = await response.text();
  let payload = text;
  if (contentType.includes('application/json') && text.trim()) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  } else if (!text.trim()) {
    payload = null;
  }

  if (!response.ok) {
    throw new Error(`ASC API request failed (${response.status}): ${JSON.stringify(payload)}`);
  }

  return payload;
}

function formatBuild(build) {
  const attrs = build.attributes || {};
  const buildNumber = attrs.version || 'unknown';
  const state = attrs.processingState || 'unknown';
  const uploaded = attrs.uploadedDate || 'unknown';
  const expires = attrs.expirationDate || 'n/a';
  return `- build=${buildNumber} | processing=${state} | uploaded=${uploaded} | expires=${expires}`;
}

function formatVersion(version) {
  const attrs = version.attributes || {};
  const versionString = attrs.versionString || 'unknown';
  const state = attrs.appStoreState || 'unknown';
  const platform = attrs.platform || 'unknown';
  const created = attrs.createdDate || 'unknown';
  const releaseType = attrs.releaseType || 'unknown';
  return `- ${versionString} | platform=${platform} | state=${state} | releaseType=${releaseType} | created=${created}`;
}

function formatBetaGroup(group) {
  const attrs = group.attributes || {};
  const name = attrs.name || group.id;
  const kind = attrs.isInternalGroup ? 'internal' : 'external';
  const link = attrs.publicLinkEnabled ? 'publicLink=enabled' : 'publicLink=disabled';
  return `- ${name} | ${kind} | ${link} | id=${group.id}`;
}

function sortAppStoreVersions(versions) {
  return [...versions].sort((left, right) => {
    const leftCreated = left.attributes?.createdDate || '';
    const rightCreated = right.attributes?.createdDate || '';
    return rightCreated.localeCompare(leftCreated);
  });
}

function sortBuilds(builds) {
  return [...builds].sort((left, right) => {
    const leftUploaded = left.attributes?.uploadedDate || '';
    const rightUploaded = right.attributes?.uploadedDate || '';
    return rightUploaded.localeCompare(leftUploaded);
  });
}

async function main() {
  if (typeof fetch !== 'function') {
    error('Global fetch is not available. Use Node 18+.');
    process.exit(1);
  }

  const { json, showBuilds, showVersions, showBetaGroups, limit, platform, appId, version, build } =
    parseArgs();

  const issuerId = process.env.APP_STORE_CONNECT_ISSUER_ID || process.env.ASC_ISSUER_ID;
  const keyId = process.env.APP_STORE_CONNECT_KEY_ID || process.env.ASC_KEY_ID;
  const keyPathRaw =
    process.env.APP_STORE_CONNECT_KEY_PATH ||
    process.env.APP_STORE_CONNECT_PRIVATE_KEY_PATH ||
    process.env.ASC_KEY_PATH;

  if (!issuerId || !keyId || !keyPathRaw) {
    error('Missing App Store Connect API credentials.');
    error(
      'Set APP_STORE_CONNECT_ISSUER_ID, APP_STORE_CONNECT_KEY_ID, and APP_STORE_CONNECT_KEY_PATH (path to .p8).'
    );
    process.exit(1);
  }

  const keyPath = path.resolve(operatorRoots.operatorPackageRoot, keyPathRaw);
  if (!fs.existsSync(keyPath)) {
    error(`App Store Connect key not found at: ${keyPath}`);
    process.exit(1);
  }

  const appStoreAppId = appId || process.env.ASC_APP_ID;
  if (!appStoreAppId) {
    error('ASC_APP_ID not set and --app-id not provided.');
    process.exit(1);
  }

  const bundleId = getIosBundleId();
  if (bundleId) {
    log(`Bundle ID: ${bundleId}`);
  }

  const token = createJwt({
    issuerId,
    keyId,
    privateKey: readPrivateKey(keyPath),
  });

  const baseUrl = 'https://api.appstoreconnect.apple.com/v1';
  const queryParts = [];
  const requestLimit = build || version ? Math.max(limit || 0, 200) : limit;
  if (requestLimit && Number.isFinite(requestLimit)) {
    queryParts.push(`limit=${encodeURIComponent(requestLimit)}`);
  }
  if (platform) queryParts.push(`filter[platform]=${encodeURIComponent(platform)}`);

  if (showVersions) {
    const versionsUrl = `${baseUrl}/apps/${appStoreAppId}/appStoreVersions?${
      queryParts.length ? `${queryParts.join('&')}&` : ''
    }fields[appStoreVersions]=versionString,appStoreState,platform,createdDate,releaseType`;
    const versions = await ascRequest(versionsUrl, token);

    if (json) {
      console.log(
        JSON.stringify(
          {
            appStoreVersions: {
              ...versions,
              data: sortAppStoreVersions(
                (Array.isArray(versions.data) ? versions.data : []).filter(entry =>
                  version ? entry.attributes?.versionString === version : true
                )
              ),
            },
          },
          null,
          2
        )
      );
    } else {
      log('App Store Versions');
      const data = sortAppStoreVersions(
        (Array.isArray(versions.data) ? versions.data : []).filter(entry =>
          version ? entry.attributes?.versionString === version : true
        )
      );
      if (!data.length) {
        log('No App Store versions returned.');
      } else {
        data.forEach(entry => console.log(formatVersion(entry)));
      }
    }
  }

  if (showBuilds) {
    // The app relationship is unordered; sort a bounded /builds query on the server.
    const buildQuery = new URLSearchParams({
      'filter[app]': appStoreAppId,
      sort: '-uploadedDate',
      limit: String(requestLimit || 10),
      'fields[builds]': 'version,processingState,uploadedDate,expirationDate',
    });
    if (build) buildQuery.set('filter[version]', build);
    const buildsUrl = `${baseUrl}/builds?${buildQuery}`;
    const builds = await ascRequest(buildsUrl, token);

    if (json && !showVersions) {
      console.log(
        JSON.stringify(
          {
            builds: {
              ...builds,
              data: sortBuilds(
                (Array.isArray(builds.data) ? builds.data : []).filter(entry =>
                  build ? entry.attributes?.version === build : true
                )
              ),
            },
          },
          null,
          2
        )
      );
    } else if (!json) {
      log('Builds');
      const data = sortBuilds(
        (Array.isArray(builds.data) ? builds.data : []).filter(entry =>
          build ? entry.attributes?.version === build : true
        )
      );
      if (!data.length) {
        log('No builds returned.');
      } else {
        data.forEach(entry => console.log(formatBuild(entry)));
      }
    }
  }

  if (showBetaGroups) {
    const betaGroupsUrl = `${baseUrl}/apps/${appStoreAppId}/betaGroups?limit=200&fields[betaGroups]=name,isInternalGroup,publicLinkEnabled,publicLink,createdDate`;
    const betaGroups = await ascRequest(betaGroupsUrl, token);

    if (json && !showVersions && !showBuilds) {
      console.log(JSON.stringify({ betaGroups }, null, 2));
    } else if (!json) {
      log('TestFlight Beta Groups');
      const data = Array.isArray(betaGroups.data) ? betaGroups.data : [];
      if (!data.length) {
        log('No TestFlight beta groups returned.');
      } else {
        data.forEach(entry => console.log(formatBetaGroup(entry)));
      }
    }
  }
}

main().catch(err => {
  error(err.message || String(err));
  process.exit(1);
});
