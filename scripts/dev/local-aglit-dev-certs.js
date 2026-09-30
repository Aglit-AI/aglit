'use strict';

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CERT_DIR = path.join(REPO_ROOT, 'certs');
const CERT_FILE = path.join(CERT_DIR, 'aglit.test.pem');
const KEY_FILE = path.join(CERT_DIR, 'aglit.test-key.pem');
const LEGACY_CERT_FILE = path.join(CERT_DIR, 'aglit.dev.pem');
const LEGACY_KEY_FILE = path.join(CERT_DIR, 'aglit.dev-key.pem');

const LOCAL_DEV_TLS_HOSTS = [
  'aglit.test',
  '*.aglit.test',
  'console.aglit.test',
  'aglit.app',
  '*.aglit.app',
  'console.aglit.app',
  'aglit.dev',
  '*.aglit.dev',
  'app.aglit.dev',
  'localhost',
  '*.localhost',
  'app.localhost',
  '127.0.0.1',
  '::1',
];

function resolveLocalDevTlsCerts() {
  const certFile = fs.existsSync(CERT_FILE) ? CERT_FILE : LEGACY_CERT_FILE;
  const keyFile = fs.existsSync(KEY_FILE) ? KEY_FILE : LEGACY_KEY_FILE;
  if (!fs.existsSync(certFile) || !fs.existsSync(keyFile)) {
    return null;
  }
  return {
    certPath: certFile,
    keyPath: keyFile,
    cert: fs.readFileSync(certFile),
    key: fs.readFileSync(keyFile),
  };
}

function assertLocalDevTlsCerts() {
  const certs = resolveLocalDevTlsCerts();
  if (certs) {
    return certs;
  }
  throw new Error(
    [
      'Local HTTPS certificates for aglit.test are missing.',
      'Run `node scripts/dev/setup-local-aglit-dev.js` once on this machine, then restart local dev.',
      `Expected cert: ${CERT_FILE}`,
      `Expected key: ${KEY_FILE}`,
    ].join('\n')
  );
}

module.exports = {
  REPO_ROOT,
  CERT_DIR,
  CERT_FILE,
  KEY_FILE,
  LOCAL_DEV_TLS_HOSTS,
  resolveLocalDevTlsCerts,
  assertLocalDevTlsCerts,
};
