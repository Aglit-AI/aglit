'use strict';

const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { homedir } = require('node:os');
const path = require('node:path');

// Deployment never inherits an interactive gcloud account. The named service
// account must already have access to this exact secret; this does not grant it.
function resolveCloudflareDeployToken({
  env = process.env,
  execute = execFileSync,
  readFile = readFileSync,
} = {}) {
  const configured = env.CLOUDFLARE_API_TOKEN?.trim();
  if (configured) return configured;

  const account = env.AGLIT_CLOUDFLARE_TOKEN_SERVICE_ACCOUNT?.trim();
  // Account-owned tokens remain outside application env bundles and source sync.
  // An explicitly named service account never falls through to another identity.
  if (!account) {
    const tokenFile =
      env.AGLIT_CLOUDFLARE_TOKEN_FILE?.trim() ||
      path.join(homedir(), '.aglit-ai', 'deployment', 'cloudflare-api-token');
    try {
      const token = readFile(tokenFile, 'utf8').trim();
      if (!/^[A-Za-z0-9_-]+$/.test(token)) throw new Error('invalid_token_file');
      return token;
    } catch (error) {
      if (error?.code !== 'ENOENT' || env.AGLIT_CLOUDFLARE_TOKEN_FILE?.trim()) {
        throw new Error(
          'Cloudflare deployment token file is unreadable or invalid; credential contents withheld.'
        );
      }
    }
  }
  if (
    !account ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]*@[a-zA-Z0-9.-]+\.iam\.gserviceaccount\.com$/.test(account)
  ) {
    throw new Error(
      'A machine deployment credential is required: configure CLOUDFLARE_API_TOKEN or ' +
        'AGLIT_CLOUDFLARE_TOKEN_FILE, or AGLIT_CLOUDFLARE_TOKEN_SERVICE_ACCOUNT with access to the exact deployment secret. ' +
        'Personal OAuth and the active gcloud account are not deployment fallbacks.'
    );
  }
  const project =
    env.AGLIT_CLOUDFLARE_TOKEN_SECRET_PROJECT?.trim() ||
    env.GCP_PROJECT_ID?.trim() ||
    'peak-tide-473203-f4';
  const secret =
    env.AGLIT_CLOUDFLARE_TOKEN_SECRET_NAME?.trim() ||
    'cloudflare-api-token-aglit-managed-device-orchestrator-prod';
  const machineEnv = { ...env, CLOUDSDK_CORE_DISABLE_PROMPTS: '1' };
  // Explicit --account must not be superseded by ambient personal credentials.
  delete machineEnv.CLOUDSDK_AUTH_ACCESS_TOKEN;
  delete machineEnv.CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE;
  delete machineEnv.CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT;
  try {
    const token = execute(
      env.GCLOUD_BIN?.trim() || 'gcloud',
      [
        'secrets',
        'versions',
        'access',
        'latest',
        `--secret=${secret}`,
        `--project=${project}`,
        `--account=${account}`,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: machineEnv }
    ).trim();
    if (!token) throw new Error('empty_token');
    return token;
  } catch {
    // Captured gcloud output can contain credentials. Never echo its Error object.
    throw new Error(
      `Machine deployment identity ${account} could not read ${secret} in ${project}. ` +
        'Verify that machine credential and its secret-level access; no personal OAuth fallback was attempted.'
    );
  }
}

module.exports = { resolveCloudflareDeployToken };
