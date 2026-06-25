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
  try {
    return execFileSync(
      process.env.GCLOUD_BIN?.trim() || 'gcloud',
      [
        'secrets',
        'versions',
        'access',
        'latest',
        `--secret=${secretName}`,
        `--project=${projectId}`,
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          CLOUDSDK_CORE_DISABLE_PROMPTS: '1',
        },
      }
    ).trim();
  } catch (error) {
    const stderr =
      error && typeof error === 'object' && 'stderr' in error
        ? String(error.stderr ?? '')
        : '';
    const message = stderr || (error instanceof Error ? error.message : String(error));
    const authExpired =
      /reauthentication failed|cannot prompt|auth login|credentials/i.test(message);
    const denied = /PERMISSION_DENIED|secretmanager\.versions\.access/i.test(message);
    const detail = authExpired
      ? 'GCP auth for the Cloudflare deploy token is expired or missing.'
      : denied
        ? 'The active GCP account cannot access the Cloudflare deploy token secret.'
        : 'Unable to read the Cloudflare deploy token from GCP Secret Manager.';
    throw new Error(
      [
        detail,
        `Secret: ${secretName}`,
        `Project: ${projectId}`,
        'Fix: export CLOUDFLARE_API_TOKEN, or refresh gcloud auth for an account that can read this secret.',
        'Suggested command: gcloud auth login && gcloud config set account <deploy-account>',
        message.trim(),
      ]
        .filter(Boolean)
        .join('\n')
    );
  }
};

const separatorIndex = process.argv.indexOf('--');
const commandArgs = separatorIndex >= 0 ? process.argv.slice(separatorIndex + 1) : process.argv.slice(2);
if (commandArgs.length === 0) {
  throw new Error('Usage: with-cloudflare-token.mjs -- <command> [...args]');
}

let cloudflareApiToken;
try {
  cloudflareApiToken = resolveCloudflareToken();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const [command, ...args] = commandArgs;
const result = spawnSync(command, args, {
  stdio: 'inherit',
  env: {
    ...process.env,
    CLOUDFLARE_API_TOKEN: cloudflareApiToken,
    CLOUDFLARE_ACCOUNT_ID:
      process.env.CLOUDFLARE_ACCOUNT_ID || '8ccd8a0c0c37fbe50594937c55680004',
  },
});

if (result.error) {
  throw result.error;
}
process.exit(result.status ?? 1);
