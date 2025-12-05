#!/usr/bin/env node
'use strict';

/**
 * Hybrid deployment script that works around Cloudflare Terraform provider bugs.
 *
 * Strategy:
 * 1. Deploy workers using Wrangler CLI (always works)
 * 2. Deploy routes and other resources using Terraform (only non-worker resources)
 *
 * This avoids the "Provider produced inconsistent result" error with startup_time_ms
 * while still managing routes and other infrastructure with Terraform.
 */

const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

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
  // Try .env.production first, fall back to .env.local for backwards compatibility
  if (loadEnvFile('.env.production')) {
    console.log('Loaded environment from .env.production');
    return;
  }
  if (loadEnvFile('.env.local')) {
    console.log('Loaded environment from .env.local (deprecated, rename to .env.production)');
    return;
  }
}

// Legacy function for backwards compatibility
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
    const child = spawn(command, args, {
      stdio: 'inherit',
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

/**
 * Upload a secret to Cloudflare Workers using wrangler
 */
function uploadSecret(secretName, secretValue, configFile = 'wrangler.toml') {
  return new Promise((resolve, reject) => {
    console.log(`  Uploading secret: ${secretName}`);
    const child = spawn('wrangler', ['secret', 'put', secretName, '--config', configFile], {
      stdio: ['pipe', 'inherit', 'inherit'],
    });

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
 * Upload APNs secrets for push notifications
 */
async function uploadAPNsSecrets() {
  const secretsDir = path.resolve(__dirname, '..', '..', 'secrets');
  const apnsKeyPath = path.join(secretsDir, `AuthKey_${process.env.APNS_KEY_ID}.p8`);

  // Check if we have all required APNs configuration
  if (!process.env.APNS_KEY_ID || !process.env.APNS_TEAM_ID || !process.env.APPLE_BUNDLE_ID) {
    console.log('  ⚠ APNs not configured (missing APNS_KEY_ID, APNS_TEAM_ID, or APPLE_BUNDLE_ID)');
    console.log('  Skipping APNs secret upload...');
    return false;
  }

  // Check if the key file exists
  if (!fs.existsSync(apnsKeyPath)) {
    console.log(`  ⚠ APNs key file not found: ${apnsKeyPath}`);
    console.log('  Skipping APNs secret upload...');
    return false;
  }

  console.log('  Found APNs configuration, uploading secrets...');

  try {
    // Upload the .p8 key file contents
    const apnsKey = fs.readFileSync(apnsKeyPath, 'utf8');
    await uploadSecret('APNS_KEY', apnsKey);

    // Upload the other APNs configuration (APPLE_BUNDLE_ID is shared with Sign In)
    await uploadSecret('APNS_KEY_ID', process.env.APNS_KEY_ID);
    await uploadSecret('APNS_TEAM_ID', process.env.APNS_TEAM_ID);
    await uploadSecret('APPLE_BUNDLE_ID', process.env.APPLE_BUNDLE_ID);
    await uploadSecret('APNS_USE_SANDBOX', process.env.APNS_USE_SANDBOX || 'false');

    console.log('  ✓ APNs secrets uploaded successfully');
    return true;
  } catch (error) {
    console.error('  ✗ Failed to upload APNs secrets:', error.message);
    return false;
  }
}

async function main() {
  loadProductionEnv();

  console.log('='.repeat(60));
  console.log('HYBRID DEPLOYMENT: Wrangler + Terraform');
  console.log('='.repeat(60));

  // Step 1: Deploy workers using Wrangler
  console.log('\n[1/3] Deploying workers with Wrangler...\n');

  try {
    await runCommand('wrangler', ['deploy', '--config', 'wrangler.toml']);
    console.log('✓ Public API worker deployed');
  } catch (error) {
    console.error('✗ Failed to deploy public API worker');
    throw error;
  }

  try {
    await runCommand('wrangler', ['deploy', '--config', 'wrangler-subdomain-proxy.toml']);
    console.log('✓ Subdomain proxy worker deployed');
  } catch (error) {
    console.error('✗ Failed to deploy subdomain proxy worker');
    throw error;
  }

  // Step 2: Upload APNs secrets for push notifications
  console.log('\n[2/3] Uploading APNs push notification secrets...\n');
  await uploadAPNsSecrets();

  // Step 3: Note about Terraform state
  console.log('\n[3/3] Terraform state management\n');
  console.log('NOTE: Workers are now deployed via Wrangler.');
  console.log('The Terraform state may be out of sync, but the workers are live.');
  console.log('Routes are managed separately via Wrangler configuration files.');

  console.log('\n' + '='.repeat(60));
  console.log('DEPLOYMENT COMPLETE');
  console.log('='.repeat(60));
  console.log('\nWorkers deployed successfully using Wrangler.');
  console.log('Both workers are now live on Cloudflare.');
}

main().catch(error => {
  console.error('\n❌ Deployment failed:', error.message);
  process.exit(1);
});
