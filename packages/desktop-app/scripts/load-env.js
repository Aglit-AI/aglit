#!/usr/bin/env node

/**
 * Load environment variables from .env.development or .env.production
 * Used by package scripts to enable code signing
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const {operatorConfigurationRoots,readOperatorFile}=require('../../../scripts/deploy/pipeline-operator-config.cjs');
const operatorRoots=operatorConfigurationRoots({sourceRoot:path.resolve(__dirname,'../../..'),packagePath:'packages/desktop-app'});

function parseEnvFile(filePath) {
  const vars = {};
  if (fs.existsSync(filePath)) {
    const content = readOperatorFile(filePath,{bound:operatorRoots.bound}).toString('utf8');
    content.split('\n').forEach(line => {
      const match = line.match(/^([^=:#]+)=(.*)$/);
      if (match) {
        const key = match[1].trim();
        let value = match[2].trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        vars[key] = value;
      }
    });
  }
  return vars;
}

function applyAppleSigningFallbackFromDevelopment({ envVars, loadedFiles, inferredPreset }) {
  if (inferredPreset !== 'production') {
    return;
  }

  const requiredAppleVars = ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'];
  const missingAppleVars = requiredAppleVars.filter(key => !envVars[key]);
  if (missingAppleVars.length === 0 && envVars.CSC_NAME) {
    return;
  }

  const devEnvPath = path.join(operatorRoots.operatorRoot, '.env.development');
  if (!fs.existsSync(devEnvPath)) {
    return;
  }

  const devEnvVars = parseEnvFile(devEnvPath);
  const fallbackKeys = ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID', 'CSC_NAME'];
  let usedFallback = false;

  for (const key of fallbackKeys) {
    if (!envVars[key] && devEnvVars[key]) {
      envVars[key] = devEnvVars[key];
      usedFallback = true;
    }
  }

  if (usedFallback) {
    loadedFiles.push('fallback root .env.development (Apple signing vars only)');
  }
}

function loadEnvFile() {
  if (process.env.SKIP_CODE_SIGNING === '1') {
    console.log('⚠️  SKIP_CODE_SIGNING=1 - skipping code signing configuration');
    // Also disable electron-builder's auto-discovery to fully skip signing
    process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
    // Prevent electron-builder from attempting to sign when a signing identity is already
    // present in the ambient environment (e.g. loaded by a parent deploy script).
    delete process.env.CSC_NAME;
    delete process.env.CSC_LINK;
    delete process.env.CSC_KEY_PASSWORD;
    delete process.env.CSC_INSTALLER_LINK;
    delete process.env.CSC_INSTALLER_KEY_PASSWORD;
    return;
  }

  // Infer target env from explicit env vars or from the command being run.
  // This script is often invoked like: `node scripts/load-env.js "NODE_ENV=production ..."`
  const argv = process.argv.slice(2);
  const commandString = argv.join(' ');
  const inferredPreset =
    (process.env.AGLIT_ENV_PRESET || process.env.ENV_PRESET || '').trim().toLowerCase() ||
    (/\bNODE_ENV=development\b/i.test(commandString) ? 'development' : '') ||
    (/\bNODE_ENV=production\b/i.test(commandString) ? 'production' : '') ||
    // Default to production for packaging/signing workflows.
    (process.env.NODE_ENV === 'development' ? 'development' : 'production');

  const envVars = {};
  const loadedFiles = [];

  // 1. Load .env.shared first (contains APPLE_TEAM_ID, CSC_NAME, etc.)
  const sharedPath = path.join(operatorRoots.operatorRoot, '.env.shared');
  if (fs.existsSync(sharedPath)) {
    Object.assign(envVars, parseEnvFile(sharedPath));
    loadedFiles.push('.env.shared');
  }

  // 2. Load root env file (contains APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD).
  // Do NOT fall back between dev/prod implicitly; production packaging should not read dev creds.
  const rootEnvName = inferredPreset === 'development' ? '.env.development' : '.env.production';
  const rootEnvPath = path.join(operatorRoots.operatorRoot, rootEnvName);
  if (fs.existsSync(rootEnvPath)) {
    Object.assign(envVars, parseEnvFile(rootEnvPath));
    loadedFiles.push(`root ${rootEnvName}`);
  } else if (inferredPreset === 'production') {
    console.warn(
      `⚠️  Missing ${rootEnvName} at repo root (${rootEnvPath}). Code signing/notarization may fail.`
    );
  }

  // 3. Load local env file (overrides)
  const localEnvName = inferredPreset === 'development' ? '.env.development' : '.env.production';
  const localEnvPath = path.join(operatorRoots.operatorPackageRoot, localEnvName);
  if (fs.existsSync(localEnvPath)) {
    Object.assign(envVars, parseEnvFile(localEnvPath));
    loadedFiles.push(`local ${localEnvName}`);
  }

  applyAppleSigningFallbackFromDevelopment({ envVars, loadedFiles, inferredPreset });

  if (loadedFiles.length > 0) {
    console.log(`🔐 Loading code signing configuration from: ${loadedFiles.join(', ')}`);

    if (envVars.CSC_NAME && envVars.CSC_NAME.startsWith('Developer ID Application:')) {
      console.log('ℹ️  Using Developer ID Application identity from CSC_NAME');
      // Some signing tools expect the name without the "Developer ID Application:" prefix.
      envVars.CSC_NAME = envVars.CSC_NAME.replace(/^Developer ID Application:\s*/i, '').trim();
      console.log('ℹ️  Stripped "Developer ID Application:" prefix for CSC_NAME');
    }

    // Apply all loaded variables to process.env
    for (const [key, value] of Object.entries(envVars)) {
      process.env[key] = value;
    }

    // Show which signing variables are set
    const signingVars = [
      'APPLE_ID',
      'APPLE_APP_SPECIFIC_PASSWORD',
      'APPLE_TEAM_ID',
      'CSC_NAME',
      'WIN_CERT_SUBJECT',
      'WIN_CERT_SHA1',
      'AGLIT_WIN_CERT_SUBJECT',
      'AGLIT_WIN_CERT_SHA1',
    ];
    const setVars = signingVars.filter(v => envVars[v]);

    if (setVars.length > 0) {
      console.log('✅ Code signing enabled with:', setVars.join(', '));
    }

    // Verify critical notarization variables
    if (envVars['APPLE_ID'] && envVars['APPLE_APP_SPECIFIC_PASSWORD'] && envVars['APPLE_TEAM_ID']) {
      console.log('✅ Notarization credentials loaded');
    } else {
      console.warn('⚠️  Incomplete notarization credentials');
      console.warn(
        '   Missing:',
        ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']
          .filter(v => !envVars[v])
          .join(', ')
      );
    }
  } else {
    console.log('⚠️  No .env files found - building without code signing');
    console.log(
      '   To enable code signing, create .env.production or .env.development (see .env.development.example)'
    );
  }
}

// Load environment variables
loadEnvFile();

// Get the command to run from arguments
let command = process.argv.slice(2).join(' ');

if (process.platform === 'win32') {
  const nodeEnvPrefix = /^NODE_ENV=([^\s]+)\s+/i;
  const match = command.match(nodeEnvPrefix);
  if (match) {
    process.env.NODE_ENV = process.env.NODE_ENV || match[1];
    command = command.replace(nodeEnvPrefix, '');
  }
}

if (!command) {
  console.error('❌ No command specified');
  process.exit(1);
}

console.log(`\n🚀 Running: ${command}\n`);

// Execute the command with loaded environment
try {
  execSync(command, {
    stdio: 'inherit',
    env: process.env,
    shell: true,
  });
} catch (err) {
  process.exit(err.status || 1);
}
