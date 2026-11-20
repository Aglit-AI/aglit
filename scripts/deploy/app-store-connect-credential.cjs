'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const secrets = require('../dev/deployer-secrets.cjs');
const files = require('../dev/deployer-file-secrets.cjs');

function storedAppStoreCredential(appId, { native = false } = {}) {
  let saved;
  try {
    const preset = appId === '6831792164' ? 'staging' : 'production';
    saved = secrets.readSecretJson('aglit-app-store-connect-api-key-' + preset);
  } catch (error) {
    if (error.code === 'DEPLOYER_SECRET_NOT_FOUND') return null;
    throw error;
  }
  if (saved?.version !== 1 || !/^[A-Z0-9]{10}$/.test(saved.keyId) ||
      !/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(saved.issuerId) ||
      (appId && saved.appId && saved.appId !== appId) ||
      typeof saved.privateKeyPem !== 'string' ||
      crypto.createPrivateKey(saved.privateKeyPem).asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw Error('Invalid App Store Connect credential for this app.');
  }
  const result = {issuerId: saved.issuerId, keyId: saved.keyId, privateKey: saved.privateKeyPem};
  if (native) {
    const directory = path.join(files.storeDirectory(), 'native-app-store-connect');
    const file = path.join(directory, 'AuthKey_' + saved.keyId + '.p8');
    files.assertPrivateDestination(file);
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    const contents = Buffer.from(saved.privateKeyPem);
    try {
      files.materializePrivateFile(file, contents);
    } finally {
      contents.fill(0);
    }
    result.keyPath = file;
  }
  return result;
}

module.exports = {storedAppStoreCredential};
