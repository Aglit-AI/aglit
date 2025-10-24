#!/usr/bin/env node
'use strict';

const path = require('path');
const { spawn } = require('child_process');
const fs = require('fs');
const ensureTerraform = require('./ensure-terraform');

const CDKTF_VERSION = '0.20.5';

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

async function run() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error('Usage: node run-cdktf.js <command> [args...]');
    process.exit(1);
  }

  loadDotEnvLocal();

  const terraformBinary = await ensureTerraform();
  const terraformDir = path.dirname(terraformBinary);

  const env = {
    ...process.env,
    PATH: `${terraformDir}${path.delimiter}${process.env.PATH || ''}`,
    TERRAFORM_BINARY: terraformBinary,
  };

  const primaryCommand = args[0];
  const remainingArgs = args.slice(1);

  const shouldRunGetFirst = ['deploy', 'destroy', 'diff'].includes(primaryCommand);

  if (shouldRunGetFirst) {
    await executeCdktf(['get'], env);
  }

  // Add Terraform flags for deploy to work around Cloudflare provider inconsistencies
  // The -target flag limits changes to specific resources
  const finalArgs = [primaryCommand, ...remainingArgs];

  await executeCdktf(finalArgs, env);
}

function executeCdktf(cliArgs, env) {
  return new Promise((resolve, reject) => {
    const child = spawn('npx', ['--yes', `cdktf-cli@${CDKTF_VERSION}`, ...cliArgs], {
      stdio: 'inherit',
      env,
    });

    child.on('close', code => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`cdktf ${cliArgs.join(' ')} exited with code ${code}`));
      }
    });

    child.on('error', reject);
  });
}

run().catch(error => {
  console.error(error.message);
  process.exit(1);
});
