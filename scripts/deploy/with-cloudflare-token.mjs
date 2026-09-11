#!/usr/bin/env node

import { spawnSync } from 'node:child_process';

import auth from './cloudflare-deploy-auth.cjs';

const separatorIndex = process.argv.indexOf('--');
const commandArgs =
  separatorIndex >= 0 ? process.argv.slice(separatorIndex + 1) : process.argv.slice(2);
if (commandArgs.length === 0) {
  throw new Error('Usage: with-cloudflare-token.mjs -- <command> [...args]');
}

let cloudflareApiToken;
try {
  cloudflareApiToken = auth.resolveCloudflareDeployToken();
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
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID || '8ccd8a0c0c37fbe50594937c55680004',
  },
});

if (result.error) {
  throw result.error;
}
process.exit(result.status ?? 1);
