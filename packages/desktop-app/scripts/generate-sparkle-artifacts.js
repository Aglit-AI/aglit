#!/usr/bin/env node

const { cleanupSparkleCache, generateSparkleAppcast } = require('./deploy');

function log(message) {
  const ts = new Date().toISOString();
  console.log(`[${ts}] [sparkle-parallel] ${message}`);
}

function main() {
  const version = (process.env.AGLIT_DEPLOY_VERSION || '').trim();
  const previousVersion = (process.env.AGLIT_SPARKLE_PREVIOUS_VERSION || '').trim();

  if (!version) {
    log('Missing AGLIT_DEPLOY_VERSION; skipping Sparkle artifact generation.');
    return;
  }

  log(`Generating Sparkle artifacts for version ${version}...`);
  generateSparkleAppcast(version, { previousVersion });
  cleanupSparkleCache({ reason: 'after parallel sparkle generation' });
  log('Sparkle artifact generation complete.');
}

try {
  main();
} catch (error) {
  const message = error?.stack || error?.message || String(error);
  console.error(`[${new Date().toISOString()}] [sparkle-parallel] ${message}`);
  process.exit(1);
}
