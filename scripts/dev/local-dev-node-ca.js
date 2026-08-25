'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function configureLocalDevNodeCa({ env = process.env, runMkcert } = {}) {
  if (env.NODE_EXTRA_CA_CERTS) {
    return env.NODE_EXTRA_CA_CERTS;
  }

  const resolveCaroot =
    runMkcert ||
    (() =>
      spawnSync('mkcert', ['-CAROOT'], {
        encoding: 'utf8',
        env,
      }));
  const result = resolveCaroot();
  if (result?.status !== 0 || typeof result?.stdout !== 'string') {
    return null;
  }

  const rootCaPath = path.join(result.stdout.trim(), 'rootCA.pem');
  if (!fs.existsSync(rootCaPath)) {
    return null;
  }
  env.NODE_EXTRA_CA_CERTS = rootCaPath;
  return rootCaPath;
}

module.exports = { configureLocalDevNodeCa };
