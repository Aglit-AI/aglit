#!/usr/bin/env node

/**
 * Load environment variables from .env.development or .env.production
 * Used by package scripts to enable code signing
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

function loadEnvFile() {
  if (process.env.SKIP_CODE_SIGNING === '1') {
    console.log('⚠️  SKIP_CODE_SIGNING=1 - skipping code signing configuration');
    return;
  }

  // Try .env.development first, then .env.production
  let envPath = path.join(__dirname, '..', '.env.development');
  let envName = '.env.development';

  if (!fs.existsSync(envPath)) {
    envPath = path.join(__dirname, '..', '.env.production');
    envName = '.env.production';
  }

  if (fs.existsSync(envPath)) {
    console.log(`🔐 Loading code signing configuration from ${envName}`);

    const envContent = fs.readFileSync(envPath, 'utf8');
    const envVars = {};

    envContent.split('\n').forEach(line => {
      const match = line.match(/^([^=:#]+)=(.*)$/);
      if (match) {
        const key = match[1].trim();
        const value = match[2].trim();
        envVars[key] = value;
        process.env[key] = value;
      }
    });

    // Show which signing variables are set
    const signingVars = ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID', 'CSC_NAME'];
    const setVars = signingVars.filter(v => envVars[v]);

    if (setVars.length > 0) {
      console.log('✅ Code signing enabled with:', setVars.join(', '));
    }

    // Verify critical notarization variables
    if (envVars['APPLE_ID'] && envVars['APPLE_APP_SPECIFIC_PASSWORD'] && envVars['APPLE_TEAM_ID']) {
      console.log('✅ Notarization credentials loaded');
    } else {
      console.warn('⚠️  Incomplete notarization credentials');
    }
  } else {
    console.log(
      '⚠️  No .env.development or .env.production file found - building without code signing'
    );
    console.log(
      '   To enable code signing, create .env.development (see .env.development.example)'
    );
  }
}

// Load environment variables
loadEnvFile();

// Get the command to run from arguments
const command = process.argv.slice(2).join(' ');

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
