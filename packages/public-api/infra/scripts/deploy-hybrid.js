#!/usr/bin/env node
'use strict';

/**
 * Wrangler deployment script for the public API, notification capability,
 * and subdomain-proxy workers.
 *
 * This repo previously experimented with Terraform/CDKTF, but that's been sunset for now.
 * Routes are managed via the `wrangler*.toml` config files.
 */

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { snapshotRemoteUi, verifyRemoteUi } = require('./verify-remote-ui.cjs');
const {workerBinding,writePublication}=require('../../../../scripts/deploy/pipeline-public-worker-publication.cjs');
const publicationFile=process.env.AGLIT_PIPELINE_PUBLICATION_PROOF;
const recoveryFile=process.env.AGLIT_PIPELINE_NATIVE_RECOVERY_PROOF;
const publicationStartedAt=Date.now(),nativePublications=[];

const WRANGLER_COMMAND = 'pnpm';
const WRANGLER_BASE_ARGS = ['exec', 'wrangler'];
const SPAWN_SHELL_OPTIONS = process.platform === 'win32' ? { shell: true } : {};

const workerBundles = {
  'wrangler.toml': 'dist/bundle/public-api/public-api-worker.js',
  'wrangler-notification.toml': 'dist/bundle/notification/notification-capability-worker.js',
  'wrangler-subdomain-proxy.toml': 'dist/bundle/subdomain/subdomain-proxy-worker.js',
};

function verifyBuiltWorkers() {
  const configs = process.env.AGLIT_PUBLIC_API_MAIN_WORKER_ONLY === '1'
    ? ['wrangler.toml']
    : Object.keys(workerBundles);
  for (const config of configs) {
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

// Legacy helper retained for backwards compatibility.
function loadDotEnvLocal() {
  const envPath = path.resolve(__dirname, '..', '..', '.env.local');
  if (!fs.existsSync(envPath)) {
    return;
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
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    console.log(`\n> ${command} ${args.join(' ')}\n`);
    const {publicationBinding,...spawnOptions}=options;
    const child = spawn(command, args, {
      stdio: 'inherit',
      ...SPAWN_SHELL_OPTIONS,
      ...spawnOptions,
      ...(publicationBinding?{stdio:['inherit','pipe','inherit']}:{}),
    });
    let nativeOutput='';
    if(publicationBinding)child.stdout.on('data',bytes=>{process.stdout.write(bytes);nativeOutput=(nativeOutput+bytes.toString()).slice(-16000);});
    child.on('close', code => {
      if (code === 0) {
        if(publicationBinding){
          const id='([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})';
          nativePublications.push({...publicationBinding,exitCode:0,completedAt:Date.now(),versionId:nativeOutput.match(new RegExp('Current Version ID:\\s*'+id,'i'))?.[1]?.toLowerCase()??null,deploymentId:nativeOutput.match(new RegExp('Deployment ID:\\s*'+id,'i'))?.[1]?.toLowerCase()??null});
        }
        resolve();
      } else {
        reject(new Error(`${command} exited with code ${code}`));
      }
    });

    child.on('error', reject);
  });
}

async function runWrangler(args, options = {}) {
  await require('../../../../scripts/deploy/pipeline-release-authorize.cjs').authorizePipelineRelease();
  const config=args[args.indexOf('--config')+1];
  if(recoveryFile)await require('../../../../scripts/deploy/pipeline-release-authorize.cjs').authorizeNativeRecovery();
  const publicationBinding=(publicationFile||recoveryFile)&&args[0]==='deploy'?workerBinding(path.resolve(__dirname,'../../../..'),config):undefined;
  // Ordinary package deploy uploads the exact dry-run bundle produced by build.
  // Historical native recovery keeps its original source/config execution path.
  const deployArgs = args[0] === 'deploy' && !recoveryFile
    ? ['deploy', workerBundles[config], '--no-bundle', ...args.slice(1)]
    : args;
  return runCommand(WRANGLER_COMMAND, [...WRANGLER_BASE_ARGS, ...deployArgs], {...options,publicationBinding});
}

/**
 * Upload a secret to Cloudflare Workers using Wrangler.
 */
async function uploadSecret(secretName, secretValue, configFile = 'wrangler.toml') {
  await require('../../../../scripts/deploy/pipeline-release-authorize.cjs').authorizePipelineRelease();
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
  if(recoveryFile&&(!path.isAbsolute(recoveryFile)||publicationFile||process.env.AGLIT_PUBLIC_API_MAIN_WORKER_ONLY!=='1'))throw Error('Separate native main-Worker repair proof required');
  if(publicationFile&&(!path.isAbsolute(publicationFile)||process.env.AGLIT_PUBLIC_API_MAIN_WORKER_ONLY==='1'))throw Error('Complete original Pipeline publication proof required');
  if (!recoveryFile) verifyBuiltWorkers();
  const uiSnapshot = snapshotRemoteUi(path.resolve(__dirname, '../../remote-access-dist'));
  const heavyDeployReleaseSignal = String(
    process.env.AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH || ''
  ).trim();
  if (heavyDeployReleaseSignal) {
    fs.writeFileSync(heavyDeployReleaseSignal, 'public-api-local-build-complete\n');
    console.log('Released the local heavy-deploy lease before Cloudflare uploads.');
  }
  loadProductionEnv();
  process.env.CLOUDFLARE_API_TOKEN =
    require('../../../../scripts/deploy/cloudflare-deploy-auth.cjs').resolveCloudflareDeployToken();

  console.log('='.repeat(60));
  console.log('DEPLOYMENT: Wrangler');
  console.log('='.repeat(60));

  console.log('\n[1/2] Deploying workers with Wrangler...\n');

  try {
    await runWrangler(['deploy', '--config', 'wrangler.toml']);
    console.log('Public API worker deployed');
  } catch (error) {
    console.error('Failed to deploy public API worker');
    throw error;
  }

  if (process.env.AGLIT_PUBLIC_API_MAIN_WORKER_ONLY === '1') {
    await verifyRemoteUi(uiSnapshot);
    if(recoveryFile){
      const authorization=await require('../../../../scripts/deploy/pipeline-release-authorize.cjs').authorizeNativeRecovery();
      require('../../../../scripts/deploy/pipeline-native-recovery-publication.cjs').writeProof({version:1,kind:'aglit-native-pipeline-recovery-publication-v1',jobId:authorization.jobId,source:authorization.sourceSha,resourceId:'public-worker',startedAt:publicationStartedAt,verifiedAt:Date.now(),workers:nativePublications,uiAssets:uiSnapshot},{root:path.resolve(__dirname,'../../../..'),file:recoveryFile});
    }
    console.log('Skipping unchanged notification and subdomain proxy workers.');
    console.log('\n' + '='.repeat(60));
    console.log('DEPLOYMENT COMPLETE');
    console.log('='.repeat(60));
    console.log('\nPublic API worker deployed successfully using Wrangler.');
    return;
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

  await verifyRemoteUi(uiSnapshot);
  const uiVerifiedAt=Date.now();

  console.log('\n[2/2] Uploading APNs push notification secrets...\n');
  await uploadAPNsSecrets();
  if(publicationFile)writePublication({root:path.resolve(__dirname,'../../../..'),file:publicationFile,jobId:process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID,source:process.env.AGLIT_DEPLOY_SOURCE_REVISION,startedAt:publicationStartedAt,verifiedAt:uiVerifiedAt,workers:nativePublications,uiAssets:uiSnapshot});

  console.log('\n' + '='.repeat(60));
  console.log('DEPLOYMENT COMPLETE');
  console.log('='.repeat(60));
  console.log('\nWorkers deployed successfully using Wrangler.');
}

main().catch(error => {
  console.error('\nDeployment failed:', error.message);
  process.exit(1);
});
