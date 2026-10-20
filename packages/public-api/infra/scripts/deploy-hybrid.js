#!/usr/bin/env node
'use strict';

/**
 * Wrangler deployment script for the public API, notification capability,
 * subdomain-proxy, and third-party API workers.
 *
 * This repo previously experimented with Terraform/CDKTF, but that's been sunset for now.
 * Routes are managed via the `wrangler*.toml` config files.
 */

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { snapshotRemoteUi, verifyRemoteUi } = require('./verify-remote-ui.cjs');
const { verifyReleaseSource } = require('../../../../scripts/deploy/verify-public-api-release-source.cjs');

const WRANGLER_COMMAND = 'pnpm';
const WRANGLER_BASE_ARGS = ['exec', 'wrangler'];
const SPAWN_SHELL_OPTIONS = process.platform === 'win32' ? { shell: true } : {};

const workerBundles = {
  'wrangler.toml': 'dist/bundle/public-api/public-api-worker.js',
  'wrangler-notification.toml': 'dist/bundle/notification/notification-capability-worker.js',
  'wrangler-subdomain-proxy.toml': 'dist/bundle/subdomain/subdomain-proxy-worker.js',
  'wrangler-third-party-api.toml': 'dist/bundle/third-party-api/third-party-api-worker.js',
};

function verifyBuiltWorkers() {
  for (const config of Object.keys(workerBundles)) {
    const file = path.resolve(__dirname, '../..', workerBundles[config]);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size === 0) {
      throw new Error(`Missing built Worker at ${file}. Run pnpm run build first.`);
    }
  }
}

function loadEnvFile(envFileName) {
  const envPath = path.resolve(__dirname, '..', '..', envFileName);
  if (!fs.existsSync(envPath)) {
    return false;
  }

  const contents = fs.readFileSync(envPath, 'utf8');
  contents.split(/\r?\n/).forEach(line => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      return;
    }

    const equalsIndex = trimmed.indexOf('=');
    if (equalsIndex === -1) {
      return;
    }

    const key = trimmed.slice(0, equalsIndex).trim();
    if (!key || process.env[key]) {
      return;
    }

    const rawValue = trimmed.slice(equalsIndex + 1).trim();
    const unquoted = rawValue.replace(/^['"]|['"]$/g, '');
    process.env[key] = unquoted;
  });

  return true;
}

function loadProductionEnv() {
  if (loadEnvFile('.env.production')) {
    console.log('Loaded environment from .env.production');
    return;
  }

  if (loadEnvFile('.env.local')) {
    console.log('Loaded environment from .env.local (deprecated, rename to .env.production)');
  }
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    console.log(`\n> ${command} ${args.join(' ')}\n`);
    const child = spawn(command, args, {
      stdio: 'inherit',
      ...SPAWN_SHELL_OPTIONS,
      ...options,
    });
    child.on('close', code => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} exited with code ${code}`));
      }
    });

    child.on('error', reject);
  });
}

async function runWrangler(args, options = {}) {
  const config = args[args.indexOf('--config') + 1];
  const deployArgs = ['deploy', workerBundles[config], '--no-bundle', ...args.slice(1)];
  return runCommand(WRANGLER_COMMAND, [...WRANGLER_BASE_ARGS, ...deployArgs], options);
}

/**
 * Upload a secret to Cloudflare Workers using Wrangler.
 */
async function uploadSecret(secretName, secretValue, configFile = 'wrangler.toml') {
  return new Promise((resolve, reject) => {
    console.log(`  Uploading secret: ${secretName}`);

    const child = spawn(
      WRANGLER_COMMAND,
      [...WRANGLER_BASE_ARGS, 'secret', 'put', secretName, '--config', configFile],
      {
        stdio: ['pipe', 'inherit', 'inherit'],
        ...SPAWN_SHELL_OPTIONS,
      }
    );

    child.stdin.write(secretValue);
    child.stdin.end();

    child.on('close', code => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Failed to upload secret ${secretName}`));
      }
    });

    child.on('error', reject);
  });
}

/**
 * Upload APNs secrets for push notifications.
 */
async function uploadAPNsSecrets() {
  const secretsDir = path.resolve(__dirname, '..', '..', 'secrets');
  const apnsKeyPath = path.join(secretsDir, `AuthKey_${process.env.APNS_KEY_ID}.p8`);

  if (!process.env.APNS_KEY_ID || !process.env.APNS_TEAM_ID || !process.env.APPLE_BUNDLE_ID) {
    console.log('  APNs not configured (missing APNS_KEY_ID, APNS_TEAM_ID, or APPLE_BUNDLE_ID)');
    console.log('  Skipping APNs secret upload...');
    return false;
  }

  if (!fs.existsSync(apnsKeyPath)) {
    console.log(`  APNs key file not found: ${apnsKeyPath}`);
    console.log('  Skipping APNs secret upload...');
    return false;
  }

  console.log('  Found APNs configuration, uploading secrets...');

  try {
    const apnsKey = fs.readFileSync(apnsKeyPath, 'utf8');
    await uploadSecret('APNS_KEY', apnsKey);
    await uploadSecret('APNS_KEY_ID', process.env.APNS_KEY_ID);
    await uploadSecret('APNS_TEAM_ID', process.env.APNS_TEAM_ID);
    await uploadSecret('APPLE_BUNDLE_ID', process.env.APPLE_BUNDLE_ID);
    await uploadSecret('APNS_USE_SANDBOX', process.env.APNS_USE_SANDBOX || 'false');

    console.log('  APNs secrets uploaded successfully');
    return true;
  } catch (error) {
    console.error('  Failed to upload APNs secrets:', error.message);
    return false;
  }
}

async function main() {
  const repoRoot = path.resolve(__dirname, '../../../..');
  const releaseSource = await verifyReleaseSource(repoRoot);
  verifyBuiltWorkers();
  const uiSnapshot = snapshotRemoteUi(path.resolve(__dirname, '../../remote-access-dist'));
  loadProductionEnv();
  process.env.CLOUDFLARE_API_TOKEN =
    require('../../../../scripts/deploy/cloudflare-deploy-auth.cjs').resolveCloudflareDeployToken();

  console.log('='.repeat(60));
  console.log('DEPLOYMENT: Wrangler');
  console.log('='.repeat(60));

  console.log('\n[1/2] Deploying workers with Wrangler...\n');

  try {
    // Admit the complete four-Worker activation once at its first write. Later
    // commits cannot interrupt that activation or discard its actual outcome.
    if (process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION !== undefined) {
      const authorization = await require('../../../../scripts/deploy/pipeline-release-authorize.cjs').authorizePipelineRelease();
      if (authorization?.authorized !== true || authorization.flowId !== 'public-api' ||
          authorization.resourceId !== 'public-worker' || authorization.listenerUpdateOnly === true ||
          authorization.sourceSha !== releaseSource || !process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID ||
          authorization.jobId !== process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID) {
        throw new Error('Exact Pipeline Worker activation authorization required; no upload started.');
      }
    } else if (await verifyReleaseSource(repoRoot) !== releaseSource) {
      throw new Error('Public API release source changed before the first upload.');
    }
    await runWrangler(['deploy', '--config', 'wrangler.toml']);
    console.log('Public API worker deployed');
  } catch (error) {
    console.error('Failed to deploy public API worker');
    throw error;
  }

  try {
    await runWrangler(['deploy', '--config', 'wrangler-notification.toml']);
    const notificationWorkerIdentity = process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?.trim();
    if (notificationWorkerIdentity) {
      await uploadSecret(
        'AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY',
        notificationWorkerIdentity,
        'wrangler-notification.toml'
      );
    } else {
      console.log(
        'Notification worker identity secret already managed by Cloudflare; preserving it'
      );
    }
    console.log('Notification capability worker deployed');
  } catch (error) {
    console.error('Failed to deploy notification capability worker');
    throw error;
  }

  try {
    await runWrangler(['deploy', '--config', 'wrangler-subdomain-proxy.toml']);
    console.log('Subdomain proxy worker deployed');
  } catch (error) {
    console.error('Failed to deploy subdomain proxy worker');
    throw error;
  }

  try {
    await runWrangler(['deploy', '--config', 'wrangler-third-party-api.toml']);
    console.log('Third-party API worker deployed');
  } catch (error) {
    console.error('Failed to deploy third-party API worker');
    throw error;
  }

  await verifyRemoteUi(uiSnapshot);

  console.log('\n[2/2] Uploading APNs push notification secrets...\n');
  await uploadAPNsSecrets();

  console.log('\n' + '='.repeat(60));
  console.log('DEPLOYMENT COMPLETE');
  console.log('='.repeat(60));
  console.log('\nWorkers deployed successfully using Wrangler.');
}

main().catch(error => {
  console.error('\nDeployment failed:', error.message);
  process.exit(1);
});
