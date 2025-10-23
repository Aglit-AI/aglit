#!/usr/bin/env node

/**
 * Load environment variables from .env.local
 * Used by package scripts to enable code signing
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

function loadEnvFile() {
  const envPath = path.join(__dirname, '..', '.env.local');

  if (fs.existsSync(envPath)) {
    console.log('🔐 Loading code signing configuration from .env.local');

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
    const signingVars = ['APPLE_ID', 'APPLE_TEAM_ID', 'CSC_NAME'];
    const setVars = signingVars.filter(v => envVars[v]);

    if (setVars.length > 0) {
      console.log('✅ Code signing enabled with:', setVars.join(', '));
    }

    // Disable electron-builder's automatic notarization
    // We handle it manually in afterSign hook
    process.env.ELECTRON_BUILDER_SIGN_HOOK = 'true';
  } else {
    console.log('⚠️  No .env.local file found - building without code signing');
    console.log('   To enable code signing, create .env.local (see .env.local.example)');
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
    shell: true
  });
} catch (err) {
  process.exit(err.status || 1);
}
