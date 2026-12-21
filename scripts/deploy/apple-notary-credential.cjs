'use strict';

const { createPrivateKey } = require('node:crypto');
const { basename } = require('node:path');
const { DEFAULT_PROJECT, readSecret, writeSecret } = require('../dev/deployer-secrets.cjs');
const { withPrivateFile } = require('../dev/deployer-file-secrets.cjs');

function credentialNameForProfile(profile) {
  return typeof profile === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(profile)
    ? 'aglit-apple-notary-' + profile
    : null;
}

function parseAppleNotaryCredential(value) {
  let pem;
  try {
    if (!value || Object.keys(value).sort().join(',') !== 'issuerId,keyId,privateKeyPem,version' ||
        value.version !== 1 || typeof value.keyId !== 'string' || !/^[A-Z0-9]{10}$/.test(value.keyId) ||
        typeof value.issuerId !== 'string' ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value.issuerId) ||
        typeof value.privateKeyPem !== 'string' || value.privateKeyPem.length > 4096 ||
        !/^-{5}BEGIN PRIVATE KEY-{5}\r?\n[A-Za-z0-9+/=\r\n]+-{5}END PRIVATE KEY-{5}\r?\n?$/.test(value.privateKeyPem)) {
      throw new Error('Invalid Apple team API key record');
    }
    pem = Buffer.from(value.privateKeyPem, 'utf8');
    const key = createPrivateKey(pem);
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
      throw new Error('Invalid Apple team signing curve');
    }
    return { keyId: value.keyId, issuerId: value.issuerId, pem };
  } catch {
    pem?.fill(0);
    throw new Error('Invalid private Apple notarization credential.');
  }
}

function readAppleNotaryCredential(name) {
  if (!name) return null;
  let bytes;
  try {
    bytes = readSecret(name);
  } catch (error) {
    if (error.code === 'DEPLOYER_SECRET_NOT_FOUND') return null;
    throw error;
  }
  try {
    if (bytes.length > 8192) throw new Error('Credential record exceeds the private input limit.');
    return parseAppleNotaryCredential(JSON.parse(bytes));
  } catch {
    throw new Error('Invalid private Apple notarization credential.');
  } finally {
    bytes.fill(0);
  }
}

function withAppleNotaryCredentials(name, fallback, run) {
  const configured = readAppleNotaryCredential(name);
  if (!configured) return run(fallback());
  const { keyId, issuerId, pem } = configured;
  try {
    return withPrivateFile(DEFAULT_PROJECT, 'AuthKey_' + keyId + '.p8', pem, appleApiKey =>
      run({ appleApiKey, appleApiKeyId: keyId, appleApiIssuer: issuerId }));
  } finally {
    // withPrivateFile writes the key before invoking its synchronous or async consumer.
    pem.fill(0);
  }
}

function notaryToolArguments(credentials) {
  if (credentials.keychainProfile) return ['--keychain-profile', credentials.keychainProfile];
  return ['--key', credentials.appleApiKey, '--key-id', credentials.appleApiKeyId,
    '--issuer', credentials.appleApiIssuer];
}

module.exports = { credentialNameForProfile, withAppleNotaryCredentials, notaryToolArguments };


if (require.main === module) {
  try {
    const [action, name, keyId, issuerId, file, ...extra] = process.argv.slice(2);
    if (action !== 'import' || extra.length ||
        !(name === 'aglit-desktop-notarization' || /^aglit-apple-notary-[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name ?? '')) ||
        !file || basename(file) !== 'AuthKey_' + keyId + '.p8') {
      throw new Error('Invalid import arguments');
    }
    const { readOperatorFile } = require('./pipeline-operator-config.cjs');
    const bytes = readOperatorFile(file, { bound: true, optional: false, maximumBytes: 4096 });
    let data;
    try {
      const value = { version: 1, keyId, issuerId, privateKeyPem: bytes.toString('utf8') };
      parseAppleNotaryCredential(value).pem.fill(0);
      data = Buffer.from(JSON.stringify(value));
      writeSecret(name, data);
    } finally {
      data?.fill(0);
      bytes.fill(0);
    }
    console.log('Imported the named Apple notarization credential.');
  } catch {
    console.error('Apple notarization import failed. Use import <credential-name> <key-id> <issuer-uuid> <absolute-private-AuthKey_ID.p8>.');
    process.exitCode = 1;
  }
}
