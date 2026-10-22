'use strict';
const { readFileSync } = require('node:fs');
const keychain = require('../dev/deployer-secrets.cjs');

// Only explicit operator overrides or this device's provisioned credential store.
function resolveCloudflareDeployToken({ env = process.env, readFile = readFileSync } = {}) {
  const configured = env.CLOUDFLARE_API_TOKEN?.trim();
  if (configured) return configured;
  const tokenFile = env.AGLIT_CLOUDFLARE_TOKEN_FILE?.trim();
  if (tokenFile) {
    try {
      const token = readFile(tokenFile, 'utf8').trim();
      if (!/^[A-Za-z0-9_-]+$/.test(token)) throw Error('invalid_token_file');
      return token;
    } catch {
      throw Error('Cloudflare deployment token file is unreadable or invalid; credential contents withheld.');
    }
  }
  const project = env.AGLIT_CLOUDFLARE_TOKEN_SECRET_PROJECT?.trim() || env.GCP_PROJECT_ID?.trim() || keychain.DEFAULT_PROJECT;
  const secret = env.AGLIT_CLOUDFLARE_TOKEN_SECRET_NAME?.trim() || 'cloudflare-api-token-aglit-managed-device-orchestrator-prod';
  const token = keychain.readSecretText(secret, { project }).trim();
  if (!/^[A-Za-z0-9_-]+$/.test(token)) throw Error('Cloudflare deployment credential is invalid; credential contents withheld.');
  return token;
}
module.exports = { resolveCloudflareDeployToken };
