#!/usr/bin/env node
'use strict';

const path = require('path');
const { spawn } = require('child_process');
const ensureTerraform = require('./ensure-terraform');

const CDKTF_VERSION = '0.20.5';

async function run() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error('Usage: node run-cdktf.js <command> [args...]');
    process.exit(1);
  }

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

  await executeCdktf([primaryCommand, ...remainingArgs], env);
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
