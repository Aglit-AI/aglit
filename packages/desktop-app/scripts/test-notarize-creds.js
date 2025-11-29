#!/usr/bin/env node

/**
 * Test notarization credentials
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Load .env.development or .env.production
let envPath = path.join(__dirname, '..', '.env.development');
if (!fs.existsSync(envPath)) {
  envPath = path.join(__dirname, '..', '.env.production');
}
const envContent = fs.readFileSync(envPath, 'utf8');

const env = {};
envContent.split('\n').forEach(line => {
  const match = line.match(/^([^=:#]+)=(.*)$/);
  if (match) {
    env[match[1].trim()] = match[2].trim();
  }
});

console.log('Testing notarization credentials...\n');
console.log('APPLE_ID:', env.APPLE_ID);
console.log('APPLE_TEAM_ID:', env.APPLE_TEAM_ID);
console.log('Password length:', env.APPLE_APP_SPECIFIC_PASSWORD?.length, 'chars\n');

try {
  const result = execSync(
    `xcrun notarytool history --apple-id "${env.APPLE_ID}" --team-id "${env.APPLE_TEAM_ID}" --password "${env.APPLE_APP_SPECIFIC_PASSWORD}"`,
    { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
  );

  console.log('✅ Credentials are valid!');
  console.log('\nRecent submissions:');
  console.log(result);
} catch (error) {
  console.error('❌ Credential test failed!');
  console.error('\nError output:');
  console.error(error.stderr || error.message);

  console.error('\n💡 Possible issues:');
  console.error(
    '1. App-specific password may have expired - generate a new one at https://appleid.apple.com'
  );
  console.error('2. Apple ID may not match the one used for this Team ID');
  console.error('3. Two-factor authentication may be blocking access');

  process.exit(1);
}
