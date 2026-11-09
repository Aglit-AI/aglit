#!/usr/bin/env node
'use strict';
// The launcher selects the environment before installation/profile discovery.
const path = require('node:path');
if (process.env.AGLIT_CLI_ENVIRONMENT && process.env.AGLIT_CLI_ENVIRONMENT !== 'dev')
  throw Error('aglit-dev cannot adopt another CLI environment');
process.env.AGLIT_CLI_ENVIRONMENT = 'dev';
require('./aglit.cjs').run();
