#!/usr/bin/env node

import { execFileSync, spawnSync } from 'node:child_process';

const DEFAULT_PROJECT_ID = 'peak-tide-473203-f4';
const DEFAULT_SECRET_NAME = 'cloudflare-api-token-aglit-managed-device-orchestrator-prod';

const resolveCloudflareToken = () => {
  if (process.env.CLOUDFLARE_API_TOKEN?.trim()) {
    return process.env.CLOUDFLARE_API_TOKEN.trim();
  }
  const projectId =
    process.env.AGLIT_CLOUDFLARE_TOKEN_SECRET_PROJECT?.trim() ||
    process.env.GCP_PROJECT_ID?.trim() ||
    DEFAULT_PROJECT_ID;
  const secretName =
    process.env.AGLIT_CLOUDFLARE_TOKEN_SECRET_NAME?.trim() || DEFAULT_SECRET_NAME;
  return execFileSync(
    process.env.GCLOUD_BIN?.trim() || 'gcloud',
    ['secrets', 'versions', 'access', 'latest', `--secret=${secretName}`, `--project=${projectId}`],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        CLOUDSDK_CORE_DISABLE_PROMPTS: '1',
      },
    }
  ).trim();
};

const separatorIndex = process.argv.indexOf('--');
const commandArgs = separatorIndex >= 0 ? process.argv.slice(separatorIndex + 1) : process.argv.slice(2);
if (commandArgs.length === 0) {
  throw new Error('Usage: with-cloudflare-token.mjs -- <command> [...args]');
}

const [command, ...args] = commandArgs;
const result = spawnSync(command, args, {
  stdio: 'inherit',
  env: {
    ...process.env,
    CLOUDFLARE_API_TOKEN: resolveCloudflareToken(),
    CLOUDFLARE_ACCOUNT_ID:
      process.env.CLOUDFLARE_ACCOUNT_ID || '8ccd8a0c0c37fbe50594937c55680004',
  },
});

if (result.error) {
  throw result.error;
}
process.exit(result.status ?? 1);
