#!/usr/bin/env node

process.env.AGLIT_LOCAL_REUSE_ONLY = '1';
process.env.AGLIT_LOCAL_FORCE_BUILD = '0';
if (!process.argv.includes('--reuse')) {
  process.argv.push('--reuse');
}

require('./deploy-local.js');
